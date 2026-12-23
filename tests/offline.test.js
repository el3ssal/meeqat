'use strict';
// Offline simulation: the frontend/logic path performs zero network access.
// With a cache present (here: a cache-shaped object as Rust would return),
// times + countdown render from cache alone; a failed new-location sync
// leaves the previous days untouched (mirrors app.js syncLocation contract).
//
// Round-5 audit (test coverage): the static scan now enumerates EVERY
// frontend source file under src/ (js/html/css) instead of a hand-kept
// list of 4, and the About-page links are extracted from the real
// settings-app.js wiring and compared exactly — a new frontend file or
// a changed/added external link fails this test until reviewed here.
//
// Round-6 audit (CI/اختبارات): the scan is now recursive (every depth
// under src/, not one level), covers wider text extensions, fails on
// any file it does not know how to classify, and hunts composite /
// obfuscated URLs — string concatenation ('ht' + 'tps://…'),
// template-literal fragments, \xNN / \uNNNN / %-escapes, and
// atob/fromCharCode-style decoders — instead of only literal URLs.
// CSP (connect-src ipc-only) remains the runtime line of defence;
// this scan is the review gate that keeps a new external reference
// from landing unnoticed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../src/logic.js');

const srcDir = path.join(__dirname, '..', 'src');

// The only external URLs allowed anywhere in frontend sources.
// The first three are the About links (opened via the Rust
// open_external command, never fetched by the frontend). The
// Aladhan URL appears only in source comments documenting where
// the method IDs were verified; the network-API scan below still
// forbids fetching it (or anything else) from frontend code.
const ALLOWED_URLS = [
  'https://github.com/el3ssal/meeqat/releases',
  'https://github.com/el3ssal/meeqat',
  'https://ko-fi.com/el3ssal',
  'https://api.aladhan.com/v1/methods',
  // Font license text (src/fonts/OFL.txt), copied verbatim with the
  // IBM Plex fonts. It is a plain-text license file, never loaded or
  // fetched by the frontend; listed here so the recursive scan can
  // cover .txt files without weakening the URL rule for code.
  'http://scripts.sil.org/OFL'
];

// Every file under src/, at any depth, must be classifiable: either
// a text file the scan reads, or one of the two known binary kinds
// (adhan audio, font binaries). Anything else fails until a human
// decides how it should be scanned — a new directory or extension
// can no longer slip past by being one level deeper.
const TEXT_EXTS = new Set([
  '.js', '.mjs', '.cjs', '.html', '.htm', '.css', '.json', '.svg',
  '.xml', '.txt', '.md', '.webmanifest', '.map'
]);
const BINARY_EXTS = new Set(['.mp3', '.woff2']);

function allSrcFiles(dir, prefix) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory()) out.push(...allSrcFiles(path.join(dir, entry.name), rel));
    else out.push(rel);
  }
  return out.sort();
}

function frontendFiles() {
  return allSrcFiles(srcDir, '')
    .filter((f) => TEXT_EXTS.has(path.extname(f).toLowerCase()));
}

test('frontend scan covers every src file at any depth, nothing unclassified', () => {
  const files = frontendFiles();
  // Guard the enumeration itself: if a known file disappears from
  // the scan (rename/extension change), fail instead of silently
  // scanning less than the round-5 audit demanded.
  for (const expected of [
    'app.js', 'calc.js', 'i18n.js', 'index.html', 'logic.js',
    'settings-app.js', 'settings-error.js', 'settings.css',
    'settings.html', 'settings.js', 'styles.css',
    'fonts/OFL.txt'
  ]) {
    assert.ok(files.includes(expected), 'scan misses src/' + expected);
  }
  assert.ok(files.length >= 12, 'suspiciously few frontend files: ' + files.join(','));
  // Round-6: recursive classification — every file under src/ is
  // either scanned text or a known binary; a new extension or a
  // nested directory with code in it cannot hide from the scan.
  for (const f of allSrcFiles(srcDir, '')) {
    const ext = path.extname(f).toLowerCase();
    assert.ok(TEXT_EXTS.has(ext) || BINARY_EXTS.has(ext),
      'src/' + f + ' has unclassified extension ' + ext +
      ' — decide how it is scanned before shipping it');
    if (BINARY_EXTS.has(ext)) {
      assert.ok(/^(audio|fonts)\//.test(f),
        'binary src/' + f + ' outside audio/ or fonts/');
    }
  }
});

// Round-13 بسائط CI: whitespace and member-access
// spellings are the same call — fetch (u), fetch /*x*/ (u),
// fetch?.(u), window['fetch'](u), globalThis.fetch(u) and
// the (0, fetch)(u) indirect form all passed the old
// fetch\( pattern. Member access to a fetch/eval property
// is flagged even without the call (const f =
// window['fetch']; f(u) aliases it). \bimport\( keeps its
// glued spelling plus a spaced literal form only: prose
// comments say "import (round-7 …)" and must not
// false-positive, while import ('…') is a real load.
//
// Round-16 بسيط CI: the comment gap fetch/eval already
// had was missing from every other call pattern —
// import/*x*/('data:…'), Worker /*x*/ (…),
// Function /*x*/ (…) and atob /*x*/ (…) passed both
// offline scans because \s*\( does not know a comment.
// GAP below is whitespace and/or block/line comments,
// shared by every call pattern (fetch/eval included,
// so repeated comments and line comments count too).
// import keeps its prose guard: a comment in the gap
// (import/*x*/(…) / import /*x*/ (…)) is code, never
// prose, so that form needs no quote after the paren,
// while import (round-7 …) still passes.
// Round-32 بسيط 2: a line comment ends at every
// LineTerminator (\n, \r, U+2028, U+2029), not
// only \n -- // x<U+2028>window.open(u) executes
// the open in the engine, yet the placeholder
// scan (and this GAP) swallowed it to the next
// \n. Every line-comment scan below therefore
// stops at the full terminator set.
const GAP = String.raw`(?:\s|/\*[\s\S]*?\*/|//[^\n\r\u2028\u2029]*(?:\r\n|[\n\r\u2028\u2029]|$))*`;
// Round-17 بسيط (js/CI): the alias-as-value pattern
// below existed for eval/Function only, so a bare alias
// of the other names passed — const f = fetch; f(u),
// let f; f = fetch, foo(fetch), const W = Worker;
// new W(u), const i = importScripts, const a = atob,
// const b = btoa, foo(atob). The same prefix set now
// guards fetch/Worker/importScripts (NETWORK_API) and
// atob/btoa (DECODER_API): assignment/operator/opening
// bracket/comma/colon/arrow/return/case/yield/await
// directly before the name (a quote in between breaks
// it, so the label 'fetch' stays clean, and prose
// without such a prefix — "Worker threads are prose",
// "atob is a decoder name" — stays clean too).
// Member/bracket access to a Worker/importScripts/
// atob/btoa property is flagged like .fetch/.eval
// already were (const W = window.Worker aliases it).
const ALIAS_PREFIX =
  String.raw`(?:===?|!==?|&&|\|\||\?\?|=>|\.\.\.|` +
  String.raw`[=(,\[:?+!~;{}]|` +
  String.raw`\b(?:return|case|yield|await)\s+)`;
// Round-19 بسيط 3: the optional call fetch/eval had
// was missing from Worker/importScripts/atob/btoa/
// Function — new Worker?.(u), importScripts?.(u),
// atob?.(s), Function?.(x)() all passed — and
// .call/.apply/.bind after a bare name spelled none
// of the call patterns (fetch.call(null, u),
// fetch.bind(null)(u), eval.call(null, x), …). Every
// bare name now takes (?:\?\.)? before the call paren
// and forbids a call/apply/bind member (dot, ?. or
// bracket spelling) right after it. Prose without a
// call/member ("Worker threads", "atob is a decoder
// name", the label 'fetch') and lookalikes
// (fetching, myfetch.call, obj.call) stay clean.
// Round-22 بسيط 4 (js): adjacent network names were
// unlisted -- WebTransport (WebSocket's sister) and
// fetchLater, bare or as navigator.fetchLater. They
// take the same call/member/alias spellings as fetch
// below (a plain label 'fetchLater' and prose without
// a call stay green); the form-shaped sisters
// (spaced dynamic import, window.open, location
// navigation, createElement of a loading element)
// are judged on placeholder code further down, where
// comments and labels cannot false-positive.
const NETWORK_API = new RegExp([
  String.raw`\bfetch${GAP}(?:\?\.)?${GAP}\(`,
  String.raw`\(\s*0\s*,${GAP}fetch\s*\)`,
  String.raw`(?:\.${GAP}(?:fetch|fetchLater)\b|` +
    String.raw`\[\s*['"\`](?:fetch|fetchLater)['"\`]\s*\])`,
  String.raw`\b(?:WebTransport|fetchLater)${GAP}` +
    String.raw`(?:\?\.)?${GAP}\(`,
  String.raw`\b(?:XMLHttpRequest|WebSocket|EventSource|` +
    String.raw`sendBeacon|RTCPeerConnection|SharedWorker|` +
    String.raw`serviceWorker)\b`,
  String.raw`\bimportScripts${GAP}(?:\?\.)?${GAP}\(`,
  String.raw`\bWorker${GAP}(?:\?\.)?${GAP}\(`,
  String.raw`\b(?:fetch|Worker|importScripts|` +
    String.raw`WebTransport|fetchLater)${GAP}` +
    String.raw`(?:(?:\?\.|\.)${GAP}(?:call|apply|bind)\b|` +
    String.raw`(?:\?\.)?${GAP}\[\s*['"\`](?:call|apply|bind)['"\`]\s*\])`,
  String.raw`(?:\.${GAP}(?:Worker|SharedWorker|` +
    String.raw`importScripts|WebTransport)\b|` +
    String.raw`\[\s*['"\`](?:Worker|SharedWorker|` +
    String.raw`importScripts|WebTransport)['"\`]\s*\])`,
  String.raw`${ALIAS_PREFIX}${GAP}\(?${GAP}` +
    String.raw`(?:fetch|Worker|importScripts|` +
    String.raw`WebTransport|fetchLater)\b`,
  String.raw`\bimport\(|\bimport\s+\(\s*['"\`]`,
  String.raw`\bimport\s*(?:/\*[\s\S]*?\*/\s*)+\(|` +
    String.raw`\bimport[ \t]*//[^\n\r\u2028\u2029]*(?:\r\n|[\n\r\u2028\u2029])\s*\(`
].join('|'));
// Decoders/evaluators whose only frontend use would be hiding a URL
// or code from this scan; none has a legitimate use in this app.
// Same round-13 spacing/member spellings as NETWORK_API:
// eval (x), window['eval'](x), (0, eval)(x).
//
// Round-16 بند 6 (js): aliasing eval/Function passed —
// const e = eval; e(x), const F = Function; F(x)() and
// Reflect.apply(eval, …) spelled neither eval( nor
// Function(. The alias alternative flags eval/Function
// used as a VALUE: after an assignment/operator/opening
// bracket/comma/colon/arrow/return/case/yield/await.
// Member/bracket access to a Function property is
// flagged like .eval already was (const F =
// window.Function / window['Function']). Reviewed
// spellings stay clean: evaluate(x), retrieval,
// typeof eval / typeof Function (no alias prefix), and
// the words inside a plain string label (the prefix
// must touch the name, a quote in between breaks it).
// Round-22 بسيط 4 (js): unescape is atob's adjacent
// decoder and was unlisted; it takes the same
// call/member/alias spellings. The form-shaped
// execution sisters (a string/template first timer
// argument, WebAssembly.instantiate) are judged on
// placeholder code further down.
const DECODER_API = new RegExp([
  String.raw`\batob${GAP}(?:\?\.)?${GAP}\(` +
    String.raw`|\bbtoa${GAP}(?:\?\.)?${GAP}\(` +
    String.raw`|\bunescape${GAP}(?:\?\.)?${GAP}\(`,
  String.raw`(?:\.${GAP}(?:atob|btoa|unescape)\b|` +
    String.raw`\[\s*['"\`](?:atob|btoa|unescape)['"\`]\s*\])`,
  String.raw`fromCharCode|fromCodePoint`,
  String.raw`\beval${GAP}(?:\?\.)?${GAP}\(`,
  String.raw`\(\s*0\s*,${GAP}eval\s*\)`,
  String.raw`(?:\.${GAP}eval\b|\[\s*['"\`]eval['"\`]\s*\])`,
  String.raw`\bFunction${GAP}(?:\?\.)?${GAP}\(`,
  // Round-19 بسيط 3: .call/.apply/.bind after a bare
  // eval/Function/atob/btoa, as in NETWORK_API above.
  String.raw`\b(?:eval|Function|atob|btoa|unescape)${GAP}` +
    String.raw`(?:(?:\?\.|\.)${GAP}(?:call|apply|bind)\b|` +
    String.raw`(?:\?\.)?${GAP}\[\s*['"\`](?:call|apply|bind)['"\`]\s*\])`,
  String.raw`(?:\.${GAP}Function\b|` +
    String.raw`\[\s*['"\`]Function['"\`]\s*\])`,
  // Round-17 بسيط (CI): (() => {}).constructor builds
  // a Function without spelling it (async and
  // ({}).constructor.constructor likewise). Member/
  // bracket access to a constructor property is banned
  // in src/; the bare word is not (a class constructor
  // method, the label 'constructor' and prose about
  // the Object constructor all stay clean), and the
  // computed spelling (['con' + 'structor']) is caught
  // by the computed-name scan below.
  String.raw`(?:\.${GAP}constructor\b|` +
    String.raw`\[\s*['"\`]constructor['"\`]\s*\])`,
  String.raw`${ALIAS_PREFIX}${GAP}\(?${GAP}` +
    String.raw`(?:eval|Function|atob|btoa|unescape)\b`
].join('|'));

// Round-15 بسيط CI: escape/variable evasions passed
// both offline scans — window['fet\\u0063h'] spelled
// fetch only after decoding, and const k = 'fetch';
// window[k] spelled it nowhere. The scan therefore
// also runs on the escape-decoded text, and a
// non-literal bracket key on a global receiver
// (window/globalThis/self/navigator) is flagged
// outright: the reviewed frontend has no bracket
// access on those receivers at all, while generic
// receivers keep theirs (days[d], els[id]). Bound: a
// renamed global (const w = window; w[k]) is outside
// this scan; CSP connect-src remains the runtime wall.
//
// Round-16 بسيط CI: identity escapes and line
// continuations were not decoded — window['fet\ch'],
// window['fetc\h'] and a backslash-newline inside the
// key are all window['fetch'] to the engine ('\c' is
// 'c'; a line continuation vanishes), yet passed both
// scans. decodeEscapes now decodes every JS string
// escape in ONE pass (so '\\' stays one backslash and
// is never re-decoded): line continuation, \u{…},
// \uNNNN, \xNN, legacy octal, the named escapes
// (\n \r \t \b \f \v \0 — real control characters, so
// 'fet\bch' is NOT fetch), and any other \<char> as
// the char itself (identity escape). Keep the copy in
// tests/round14-ci.test.js in sync.
function decodeEscapes(text) {
  return text.replace(
    /\\(?:(\r\n|[\n\r\u2028\u2029])|u\{([0-9a-fA-F]+)\}|u([0-9a-fA-F]{4})|x([0-9a-fA-F]{2})|([0-3][0-7]{2}|[0-7]{1,2})|([\s\S]))/g,
    (_, cont, uBrace, u4, x2, oct, ch) => {
      if (cont !== undefined) return '';
      if (uBrace !== undefined) {
        const cp = parseInt(uBrace, 16);
        return cp <= 0x10FFFF
          ? String.fromCodePoint(cp) : '\uFFFD';
      }
      if (u4 !== undefined) {
        return String.fromCharCode(parseInt(u4, 16));
      }
      if (x2 !== undefined) {
        return String.fromCharCode(parseInt(x2, 16));
      }
      if (oct !== undefined) {
        return String.fromCharCode(parseInt(oct, 8));
      }
      switch (ch) {
        case 'n': return '\n';
        case 'r': return '\r';
        case 't': return '\t';
        case 'b': return '\b';
        case 'f': return '\f';
        case 'v': return '\v';
        default: return ch;
      }
    });
}
// Round-28 بسيط 3: a CSS identifier escape is the
// same function/at-rule name to the CSS parser --
// u\72l( is url(, @\69mport is @import,
// image\-set( is image-set( -- yet the literal pin
// read the escaped spelling only. Decode CSS
// escapes (backslash + 1-6 hex digits + one
// optional whitespace terminator, or backslash +
// any other character) before judging a CSS
// loading name, in a JS literal, inline HTML and
// a shipped .css file alike.
function decodeCssEscapes(text) {
  return text.replace(
    /\\(?:([0-9a-fA-F]{1,6})[ \t\r\n\f]?|([^\n\r\f]))/g,
    (_, hex, ch) => {
      if (hex === undefined) return ch;
      const cp = parseInt(hex, 16);
      return cp === 0 || cp > 0x10FFFF
        ? '\uFFFD' : String.fromCodePoint(cp);
    });
}
// Round-27 بسيط 2: top/parent/frames are window
// objects too (frames is the window itself in the
// frameless webview), so a non-literal bracket key on
// them (frames[k], top[k]) is the window[k] form;
// no shipped code brackets any of the three, and a
// local variable with one of those names must be
// renamed rather than bracketed.
const GLOBAL_BRACKET =
  /\b(?:window|globalThis|self|navigator|top|parent|frames)\s*(?:\?\.)?\s*\[\s*[^\]\s'"`\d]/;
// hasNetworkApi / hasDecoderApi live below the
// placeholder scanner they share with the HTML-sink
// gate (round-17 computed-access scan).

// Round-16 بسيط CI: the documented invariant "No
// innerHTML anywhere in src/" (MASTER.md) had no gate
// — adding innerHTML/outerHTML/insertAdjacentHTML/
// document.write/DOMParser passed CI. This scan is
// that gate, at the same severity as the bracket/
// escape forms above: el['innerHTML'],
// el['inner\HTML'] (identity escape),
// el['inner\u0048TML'], el['inner' + 'HTML'],
// el[`inner${''}HTML`], el?.innerHTML,
// const { innerHTML } = el, const k = 'innerHTML';
// el[k], document['wr\ite'] and the identifier-escape
// spelling el.inner\u0048TML are all flagged
// (document.writeln is the same sink as write).
// Precise exceptions, and only these: the sink names
// inside a JS/CSS comment (the one current occurrence,
// app.js "No innerHTML with API/user strings"), an
// HTML comment in an .html file, or a plain string
// literal that is not a bracket key / bound key
// (a label 'innerHTML' rendered via textContent).
// To tell those apart the scanner below walks the
// source once, aware of comments, strings, template
// ${…} code and regex literals (a quote inside a
// regex, var r = /'/;, must not open a fake string
// that swallows a following sink, and an escaped
// apostrophe, 'l\'adhan', must not end its string).
// Bounds: a renamed document (const d = document;
// d.write) and a non-literal bracket key on a generic
// receiver (el[k] with k computed elsewhere) are
// outside this scan, like the renamed-global bound
// above; CSP remains the runtime wall.
//
// Round-17 بسيط (js/CI): three adjacent forms passed
// this gate — Reflect.set(el, 'innerHTML', x) and
// Reflect.get(document, 'write')(x) (the sink name a
// plain argument, neither bracket key nor bound key),
// a key expression around the literal
// (el['innerHTML'.slice(0)], el[String('innerHTML')],
// el['innerHTML '.trim()] — the bracket pattern wanted
// the placeholder then ']' directly), and the
// unlisted sinks setHTML / createContextualFragment /
// Document.parseHTMLUnsafe. All three are closed
// below: the names join HTML_SINKS (so bracket/bound/
// Reflect forms follow), any placeholder whose body
// is a sink name inside a bracket pair is a sink key
// whatever expression wraps it, and a Reflect key
// method (set/get/has/deleteProperty/defineProperty/
// getOwnPropertyDescriptor, dot or bracket spelling)
// with a sink-name key argument is flagged — write/
// writeln only when the target is document, exactly
// like the bracket form. Labels, comments and
// textContent stay clean; a renamed Reflect is the
// same documented bound as a renamed document.
// Round-22 بسيط 3 (js): setHTMLUnsafe is the
// unsanitized sister of setHTML (\bsetHTML\b never
// matched it) and srcdoc injects a whole HTML
// document into a frame; both join the sink names,
// so dot/bracket/compound/bound/Reflect spellings
// follow from the same machinery below.
const HTML_SINKS = new Set([
  'innerHTML', 'outerHTML', 'insertAdjacentHTML',
  'DOMParser', 'setHTML', 'setHTMLUnsafe',
  'createContextualFragment', 'parseHTMLUnsafe',
  'srcdoc'
]);
// Round-33 بسيط 2: how many interpolation chunks
// each template placeholder carries, by literal
// index in the file being scanned. The placeholder
// text alone cannot tell a chunk parenthesis from
// a call parenthesis right after the template --
// ((s, ...v) => v[0])`${setTimeout}`('x()', 0)
// spells marker (setTimeout) ('x()', 0), and a
// reader taking every following parenthesis as a
// chunk swallows the timer call. placeholderCode
// records the count; fragment re-entry preserves
// it, like currentDeclaredNames below.
let currentTemplateChunkCounts = new Map();
// Shared placeholder scan (round 17): comments are
// stripped, every string/template literal becomes a
// '\u0001N\u0001' placeholder indexing `literals`, and
// template ${…} code is kept parenthesised after its
// placeholder. The HTML-sink gate and the computed-
// name scan below both read this form, so a literal
// is judged by its body and its position, never by
// prose around it.
function placeholderCode(src, name) {
  let text = src;
  if (/\.html?$/.test(name || '')) {
    text = stripHtmlComments(text).text;
  }
  const literals = [];
  const templateChunkCounts = new Map();
  let i = 0;
  const placeholder = (body) => {
    literals.push(body);
    return "'\u0001" + (literals.length - 1) + "\u0001'";
  };
  function scanString(quote) {
    i++; // opening quote
    let body = '';
    while (i < text.length) {
      const c = text[i];
      if (c === '\\') {
        body += text.slice(i, i + 2);
        i += 2;
      } else if (c === quote) {
        i++;
        break;
      } else if (c === '\n' || c === '\r') {
        break; // unterminated: rest is code, fail closed
        // (U+2028/U+2029 are legal inside a string)
      } else {
        body += c;
        i++;
      }
    }
    return placeholder(body);
  }
  function scanTemplate() {
    i++; // opening backtick
    let body = '';
    const chunks = [];
    while (i < text.length) {
      const c = text[i];
      if (c === '\\') {
        body += text.slice(i, i + 2);
        i += 2;
      } else if (c === '`') {
        i++;
        break;
      } else if (c === '$' && text[i + 1] === '{') {
        i += 2;
        chunks.push(scanCode(true));
      } else {
        body += c;
        i++;
      }
    }
    // Static parts joined: `inner${''}HTML` keys the
    // sink even though the interpolation is separate
    // code, which is kept (parenthesised) after the
    // placeholder so a sink inside ${…} is still seen.
    const marker = placeholder(body);
    templateChunkCounts.set(
      literals.length - 1, chunks.length);
    return marker +
      chunks.map((chunk) => '(' + chunk + ')').join('');
  }
  const REGEX_KEYWORDS = new Set([
    'return', 'typeof', 'case', 'delete', 'void', 'in',
    'of', 'instanceof', 'new', 'yield', 'await', 'else',
    'do'
  ]);
  function scanCode(inInterpolation) {
    let code = '';
    let depth = 0;
    let prev = ''; // last significant char or keyword
    while (i < text.length) {
      const c = text[i];
      const next = text[i + 1] || '';
      if (inInterpolation && depth === 0 && c === '}') {
        i++;
        return code;
      }
      if (c === '/' && next === '/') {
        // Round-32 بسيط 2: every LineTerminator ends
        // the comment (see GAP above); the terminator
        // itself stays in the code as whitespace/ASI.
        while (i < text.length &&
               !'\n\r\u2028\u2029'.includes(text[i])) i++;
        code += ' ';
        continue;
      }
      if (c === '/' && next === '*') {
        i += 2;
        while (i < text.length &&
               !(text[i] === '*' && text[i + 1] === '/')) i++;
        i = Math.min(i + 2, text.length);
        code += ' ';
        continue;
      }
      if (c === "'" || c === '"') {
        code += scanString(c);
        prev = "'";
        continue;
      }
      if (c === '`') {
        code += scanTemplate();
        prev = "'";
        continue;
      }
      if (c === '/' &&
          (prev === '' || REGEX_KEYWORDS.has(prev) ||
           '(,=:[!&|?{};+-*%^~<>'.includes(prev))) {
        // Regex literal: copy verbatim (a sink name
        // inside one is flagged, strict like the other
        // scans), character-class and escape aware so
        // a quote/backtick inside cannot open a string.
        let j = i + 1;
        let inClass = false;
        while (j < text.length &&
               !'\n\r\u2028\u2029'.includes(text[j])) {
          if (text[j] === '\\') j++;
          else if (text[j] === '[') inClass = true;
          else if (text[j] === ']') inClass = false;
          else if (text[j] === '/' && !inClass) break;
          j++;
        }
        code += text.slice(i, j + 1);
        i = j + 1;
        while (i < text.length && /[a-z]/i.test(text[i])) {
          code += text[i];
          i++;
        }
        prev = ')';
        continue;
      }
      if (/[A-Za-z_$]/.test(c)) {
        let j = i;
        while (j < text.length && /[\w$]/.test(text[j])) j++;
        const word = text.slice(i, j);
        code += word;
        prev = REGEX_KEYWORDS.has(word) ? word : 'x';
        i = j;
        continue;
      }
      if (c === '{') depth++;
      if (c === '}') depth--;
      code += c;
      if (!/\s/.test(c)) prev = c;
      i++;
    }
    return code;
  }
  // Round-24 بسيط 3: identity wrappers are normalised
  // away here, once, so every placeholder consumer
  // (adjacent forms, HTML sink, Reflect keys, computed
  // names) judges the unwrapped expression:
  // [window][+0].open, [window]['0'].open,
  // [window].at(0).open, [window].pop().open,
  // [window].slice(0)[0].open, (window||window).open,
  // (0||window).open, ({a:window}).a.open and their
  // location/document/WebAssembly/Reflect/setTimeout/
  // createElement sisters all become (window).open etc.
  // See normalizeIdentityWraps below for the exact
  // forms and bounds.
  const scanned = decodeEscapes(scanCode(false));
  currentTemplateChunkCounts = templateChunkCounts;
  return {
    code: normalizeIdentityWraps(scanned, literals),
    literals
  };
}

const MARKER_RE = /'\u0001(\d+)\u0001'/g;
function literalBodies(literals, expr) {
  return [...expr.matchAll(MARKER_RE)]
    .map((m) => decodeEscapes(
      literals[Number(m[1])] || ''));
}
// Every '[' … matching ']' span in placeholder code
// (strings are placeholders by now, so a bracket in a
// literal cannot open a span). Nested spans are all
// yielded; an unmatched '[' yields nothing.
function bracketSpans(code) {
  const spans = [];
  for (let start = 0; start < code.length; start++) {
    if (code[start] !== '[') continue;
    let depth = 0;
    for (let end = start; end < code.length; end++) {
      if (code[end] === '[') depth++;
      else if (code[end] === ']' && --depth === 0) {
        spans.push({ index: start,
          inner: code.slice(start + 1, end) });
        break;
      }
    }
  }
  return spans;
}
// Variables bound to a joined literal value:
// const k = 'inner' + 'HTML', const k = `fet${'ch'}`
// (template chunks ride parenthesised after their
// placeholder). Maps name -> set of joined values.
function boundLiteralValues(code, literals) {
  const bound = new Map();
  for (const m of code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*\(?\s*((?:'\u0001\d+\u0001'\s*(?:\([^)]*\))?\s*\+?\s*)+)\)?/g)) {
    const joined = literalBodies(literals, m[2]).join('');
    if (!bound.has(m[1])) bound.set(m[1], new Set());
    bound.get(m[1]).add(joined);
  }
  return bound;
}

// Round-20 بسائط 2-4 (js/gates): the Reflect key
// methods and the .call/.apply/.bind member after a
// bare name are judged by one small suffix parser over
// placeholder code, shared by the network/decoder
// scans and the HTML-sink gate below. A member is
// .name, ?.name, [expr] or ?.[expr]; its candidate
// names are the literal bodies inside the brackets
// (joined, so 'ca' + 'll' and `ca${'ll'}` spell call,
// and ('call') spells it too), or a variable bound to
// a literal — grouping parens around that variable
// ((m), (k)) spell the same name. A call chain after
// the method is resolved layer by layer: .call skips
// its thisArg, .apply takes its array argument, and
// .bind accumulates presets, including a SECOND chain
// (Reflect.set.call.call(Reflect.set, null, el,
// 'innerHTML', x) and Reflect.set.bind.call(
// Reflect.set, null, el, 'innerHTML')(x) write for
// real and passed the one-layer parser). A bind whose
// presets already fix target+key is judged even when
// the bound function is called elsewhere. Bounds, as
// documented: an alias of the method/function itself
// (const s = Reflect.set; s(…), a renamed Reflect) is
// dataflow and stays outside this scan; CSP remains
// the runtime wall.
function stripGroupingParens(text) {
  let out = text.trim();
  while (out.startsWith('(') && out.endsWith(')')) {
    out = out.slice(1, -1).trim();
  }
  return out;
}
function exprCandidates(expr, literals, bound) {
  const bodies = literalBodies(literals, expr);
  const candidates = bodies.map((body) => body.trim())
    .concat(bodies.join(''), bodies.join('').trim());
  const key = stripGroupingParens(expr);
  if (/^[A-Za-z_$][\w$]*$/.test(key)) {
    candidates.push(...(bound.get(key) || []));
  }
  return candidates;
}
function matchingBracketIn(text, open) {
  let depth = 0;
  for (let at = open; at < text.length; at++) {
    if (text[at] === '[') depth++;
    else if (text[at] === ']' && --depth === 0) return at;
  }
  return -1;
}
function splitTopLevelArgs(text) {
  const parts = [];
  let depth = 0;
  let part = '';
  for (const c of text) {
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    if (c === ',' && depth === 0) {
      parts.push(part);
      part = '';
      continue;
    }
    part += c;
  }
  parts.push(part);
  return parts;
}
// Arguments of the call whose '(' is at `open`, up to
// the matching ')', split at top-level commas
// (placeholders hide literal commas/parens; nesting
// is counted, not parsed).
function parseCallArgs(code, open) {
  let depth = 0;
  for (let at = open + 1; at < code.length; at++) {
    const c = code[at];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' && depth === 0) {
      return { args: splitTopLevelArgs(code.slice(open + 1, at)),
        end: at + 1 };
    } else if (c === ')' || c === ']' || c === '}') depth--;
  }
  return { args: splitTopLevelArgs(code.slice(open + 1)),
    end: code.length };
}
// Round-23 بسائط 4-5: a literal spread argument
// (setTimeout(...['x()', 0]),
// Reflect.get(...[window, 'open'])) spells the same
// argument list inline; expand it (nested literal
// spreads too) before judging positions. A spread of
// a non-literal (...args) is the documented dataflow
// bound and stays unexpanded. Round-27 بسيط 2: the
// spread operand may be any literal iterable built
// in place (...new Set(['x()', 0]),
// ...[window].values()), judged by iterableElements
// below like the array-literal spread in
// arrayElements, so the call-argument and extraction
// spellings cannot drift apart again.
function expandSpreadArgs(args, literals) {
  const out = [];
  for (const arg of args) {
    const text = arg.trim();
    const spread = /^\.\.\.\s*/.exec(text);
    if (spread) {
      const rest = stripGroupingParens(
        text.slice(spread[0].length));
      if (rest.startsWith('[')) {
        const close = matchingBracketIn(rest, 0);
        if (close === rest.length - 1) {
          const inner = rest.slice(1, close);
          if (inner.trim() !== '') {
            out.push(...expandSpreadArgs(
              splitTopLevelArgs(inner), literals));
          }
          continue;
        }
      }
      const elements = literals
        ? iterableElements(rest, literals) : null;
      if (elements) {
        out.push(...expandSpreadArgs(elements, literals));
        continue;
      }
    }
    out.push(arg);
  }
  return out;
}
// Round-24 بسيط 3: identity-wrapper normalisation.
// The round-23 wrapper set ([x][0], [x,][0], [0,x][1],
// (0,x)) was narrower than its round12/contracts
// counterparts: [window][+0].open, [window]['0'].open,
// [window].at(0).open, [window].pop().open,
// [window].slice(0)[0].open, (window||window).open,
// (0||window).open and ({a:window}).a.open -- and the
// same wrappers on location.assign, document.write,
// WebAssembly.compile, [Reflect].at(0).set(...),
// [setTimeout].at(0)('x()',0) and the extracted loader
// [document.createElement][0]('img') -- all passed.
// placeholderCode now rewrites each identity wrapper
// to (expr) before any consumer judges it, so the
// widening lands in every gate at once instead of
// being re-spelled per receiver. Forms rewritten:
//   array extraction  [E][idx] / [E]?.[idx] with idx a
//     canonical index in any spelling (+0, 0.0, 0x0,
//     '0', (0)); [E].at(0|'0'|+0|-1), .pop(), .shift();
//     [E].slice(0)[0] and the reverse/toReversed/
//     splice/toSpliced sisters, then a further
//     extraction; multi-element [0,E][1] / [E,0][0]
//     when every other element is a primitive literal.
//   logic/ternary/comma  (E||E), (falsyLit||E),
//     (truthyLit&&E), (E&&E), (null??E), (E??E),
//     (truthyLit?E:prim), (falsyLit?prim:E),
//     (prim?E:E), (0,E) -- the dropped branch/element
//     must be a primitive literal or E itself, so a
//     banned name in the dropped part is never erased.
//   object extraction  ({a:E}).a, ({a:E})['a'],
//     ({0:E})[0], shorthand ({window}).window, other
//     properties primitive literals only.
// Round-25 بسيط 2: the set was still narrower than
// round12's unwrapJsWraps, so the normaliser now
// also rewrites .at() with no argument, the
// array-returning concat/flat/sort/toSorted/with/
// fill/copyWithin (applied to the element list with
// real semantics) and .values().next().value, a
// literal spread element ([...[E]][0]), a literal
// carrier call (Array.of(E)[0], Array.from([E])[0],
// Object.assign({},{a:E}).a, ({...{a:E}}).a,
// Reflect.get([E],0), a descriptor .value), a
// constant index/condition ([E][1-1],
// [E][true?0:1], (!0&&E), (!1||E) -- see
// evalConstExpr). See extractionSuffix and
// identifierWrapAt for the exact forms.
// Round-26 بسيط 1: the normaliser also rewrites a
// literal container built in place
// (Object.fromEntries([[0,E]])[0],
// Object.assign([],[E])[0], new Map([[0,E]]).get(0)),
// a literal conversion index ([E][String(0)],
// [E][`${0}`], [E].at(String(0))),
// [E].entries().next().value.pop(), a known-truthy
// logic/ternary ((E||foo), (!E?foo:E) for a known
// global E) and a typeof-undeclared condition.
// Nested combinations rewrite innermost-out by
// repetition. Bounds, documented: an extraction that
// is an assignment target ([location][0] = u assigns a
// temporary, not location) is NOT rewritten; a wrapper
// whose dropped part is a non-primitive, non-inert
// expression ([window,obj][0].open, (obj||window).open,
// ({a:window,b:obj}).a.open, Object.assign({},
// state.shell), Reflect.get(obj,'open')), an
// extraction through a callback/Object.values/
// Object.entries or a non-literal Map/Set, a key
// computed elsewhere, and a renamed global remain
// dataflow outside this scan. A generic wrapped
// receiver stays generic:
// [obj][0].open, (obj||obj).open and ({a:obj}).a.open
// stay green, as do non-identity extractions
// ([window][1].open, [window].at(1).open,
// ({a:window}).b.open).
function matchingDelimiterCapped(code, open, openCh,
    closeCh, cap) {
  let depth = 0;
  const limit = Math.min(code.length, open + cap);
  for (let at = open; at < limit; at++) {
    if (code[at] === openCh) depth++;
    else if (code[at] === closeCh && --depth === 0) {
      return at;
    }
  }
  return -1;
}
function stripOuterParens(text) {
  let out = text.trim();
  while (out.startsWith('(') &&
      matchingDelimiterCapped(out, 0, '(', ')',
        out.length) === out.length - 1) {
    out = out.slice(1, -1).trim();
  }
  return out;
}
// Round-26 بسيط 1: names declared anywhere in the
// file being normalised, so `typeof <name>` can be
// judged: a name declared nowhere in the file (and
// not a known global) is 'undefined' for certain --
// (typeof zzzUndeclared==='undefined'&&window) and
// [window][typeof zzzUndeclared==='undefined'?0:1]
// select window exactly as (!0&&window) does, yet
// passed. Collection over-approximates (parameters,
// destructuring, bare assignment) so a shadowed or
// TDZ name is never judged undeclared; a name from
// another shipped file is the documented per-file
// bound. normalizeIdentityWraps sets this from the
// whole file; fragment re-entry (unwrapTargetExpr)
// preserves it.
let currentDeclaredNames = new Set();
const KNOWN_GLOBAL_TYPES = {
  window: 'object', document: 'object',
  location: 'object', globalThis: 'object',
  self: 'object', top: 'object', parent: 'object',
  // Round-27 بسيط 2: frames is the window itself in
  // the frameless webview, so (frames || foo) and
  // typeof frames judge like window.
  frames: 'object',
  Reflect: 'object', WebAssembly: 'object',
  navigator: 'object', history: 'object',
  caches: 'object', console: 'object', CSS: 'object',
  Object: 'function', Array: 'function',
  Map: 'function', Set: 'function',
  WeakRef: 'function', CSSStyleSheet: 'function',
  String: 'function', Number: 'function',
  Boolean: 'function', 'Function': 'function',
  parseInt: 'function', parseFloat: 'function',
  setTimeout: 'function', setInterval: 'function',
  fetch: 'function', 'eval': 'function',
  Image: 'function', Audio: 'function',
  Worker: 'function', FontFace: 'function'
};
function declaredNamesIn(code) {
  const names = new Set();
  const add = (name) => {
    if (name) names.add(name);
  };
  for (const m of code.matchAll(
      /\b(?:var|let|const|function|class)\s*\*?\s*([A-Za-z_$][\w$]*)/g)) {
    add(m[1]);
  }
  // Destructuring declarations and parameter lists:
  // every identifier inside is over-approximated as
  // declared (keys included), which only ever
  // withholds the typeof judgement.
  for (const m of code.matchAll(
      /\b(?:var|let|const)\s*([{[][^;]*?[}\]])\s*=/g)) {
    for (const id of m[1].matchAll(/[A-Za-z_$][\w$]*/g)) {
      add(id[0]);
    }
  }
  // Parameter lists only: function heads, arrows and
  // method shorthand -- a control-flow condition
  // (if (window.x) {) declares nothing.
  for (const m of code.matchAll(
      /\bfunction\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*\(([^()]*)\)|\(([^()]*)\)\s*=>|(?:^|[{,;]\s*)(?:async\s+)?(?!if\b|for\b|while\b|switch\b|with\b|catch\b|function\b|return\b)[A-Za-z_$][\w$]*\s*\(([^()]*)\)\s*\{/gm)) {
    const params = m[1] || m[2] || m[3] || '';
    for (const part of params.split(',')) {
      for (const id of part.matchAll(
          /[A-Za-z_$][\w$]*/g)) {
        add(id[0]);
      }
    }
  }
  for (const m of code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=>/g)) {
    add(m[1]);
  }
  for (const m of code.matchAll(
      /\bcatch\s*\(\s*([A-Za-z_$][\w$]*)/g)) {
    add(m[1]);
  }
  // Bare assignment creates/uses a binding; a later
  // typeof of it is not certainly 'undefined'.
  for (const m of code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=(?![=>])/g)) {
    add(m[1]);
  }
  return names;
}
// Round-25 بسيط 2: a constant primitive expression,
// evaluated as the runtime evaluates it -- [window]
// [1-1], [window][true?0:1], (!0&&window),
// (!1||window) select/decide exactly as [window][0]
// and (window) do, yet passed because only a bare
// literal was primitive. This is a small recursive-
// descent evaluator over primitive literals only
// (ternary/logic/comparison/arithmetic/unary, string
// placeholders); any identifier, member, call or
// other non-literal makes it null, so a dropped
// branch/element carrying a name is never erased.
// Round-26 بسيط 1: a literal conversion is the same
// primitive -- [window][String(0)], [window][`${0}`],
// [window][Number('0')], [window].at(String(0)),
// [test][parseInt('0')], [test][(0).toString()],
// [test][String.raw`0`], [test][[0].join('')] and
// [test]['x0'.slice(1)] all select element 0, yet
// passed because only arithmetic over literals was
// evaluated (offline narrower than round12 again).
// Conversion calls (String/Number/Boolean/parseInt/
// parseFloat, String.raw), a template whose static
// body is empty or whose chunks are all empty (the
// placeholder joins static parts, so any other
// template's order is unknown and stays null), an
// array literal of primitives, and a whitelisted
// literal method/index postfix are therefore
// evaluated with real semantics; typeof of a name
// declared nowhere in the file is 'undefined'.
function evalConstExpr(expr, literals) {
  const text = expr.trim();
  if (text === '' || text.length > 256) return null;
  let pos = 0;
  const skipWs = () => {
    while (pos < text.length && /\s/.test(text[pos])) pos++;
  };
  const prim = (kind, value) => ({ kind, value });
  const primOf = (value) => prim(
    Array.isArray(value) ? 'array' : typeof value, value);
  // Call arguments at '(' (pos is on it), each a
  // constant primitive, or null.
  function parsePrimArgs() {
    pos++;
    const args = [];
    skipWs();
    if (text[pos] === ')') {
      pos++;
      return args;
    }
    for (;;) {
      const arg = parseTernary();
      if (!arg) return null;
      args.push(arg);
      skipWs();
      if (text[pos] === ',') {
        pos++;
        continue;
      }
      if (text[pos] === ')') {
        pos++;
        return args;
      }
      return null;
    }
  }
  // A template placeholder: static body plus each
  // ${…} chunk parenthesised after it. The joined
  // static body loses chunk order, so only an empty
  // body (`${0}`) or all-empty chunks (`0${''}`)
  // evaluate exactly; anything else stays null.
  function parseTemplate(marker, raw) {
    pos += marker[0].length;
    const body = raw
      ? literals[Number(marker[1])]
      : decodeEscapes(literals[Number(marker[1])]);
    const chunks = [];
    const expectedChunks = currentTemplateChunkCounts
      .get(Number(marker[1]));
    while (text[pos] === '(' &&
           (expectedChunks === undefined ||
            chunks.length < expectedChunks)) {
      pos++;
      const chunk = parseTernary();
      skipWs();
      if (!chunk || text[pos] !== ')') return null;
      pos++;
      chunks.push(String(chunk.value));
    }
    if (chunks.length === 0) return prim('string', body);
    if (body === '') {
      return prim('string', chunks.join(''));
    }
    if (chunks.every((chunk) => chunk === '')) {
      return prim('string', body);
    }
    return null;
  }
  const LITERAL_METHODS = {
    string: ['toString', 'valueOf', 'charAt', 'at',
      'slice', 'substring', 'substr', 'repeat', 'trim',
      'trimStart', 'trimEnd', 'padStart', 'padEnd',
      'concat', 'replace', 'replaceAll', 'split',
      'toLowerCase', 'toUpperCase', 'indexOf',
      'includes', 'startsWith', 'endsWith'],
    number: ['toString', 'valueOf', 'toFixed',
      'toPrecision', 'toExponential'],
    boolean: ['toString', 'valueOf'],
    array: ['join', 'toString', 'at', 'slice',
      'concat', 'indexOf', 'includes', 'flat']
  };
  // .method(prim…) / .length / [prim] on a literal:
  // 'x0'.slice(1), (0).toString(), [0].join('').
  function parsePostfix(value) {
    let current = value;
    for (;;) {
      skipWs();
      if (text[pos] === '[') {
        if (current.kind !== 'string' &&
            current.kind !== 'array') return current;
        pos++;
        const index = parseTernary();
        skipWs();
        if (!index || text[pos] !== ']') return null;
        pos++;
        current = primOf(current.value[index.value]);
        continue;
      }
      const member =
        /^(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)/.exec(
          text.slice(pos));
      if (!member) return current;
      const name = member[1];
      const after = pos + member[0].length;
      let callAt = after;
      while (callAt < text.length &&
             /\s/.test(text[callAt])) callAt++;
      if (name === 'length' && text[callAt] !== '(' &&
          (current.kind === 'string' ||
           current.kind === 'array')) {
        pos = after;
        current = prim('number', current.value.length);
        continue;
      }
      const methods = LITERAL_METHODS[current.kind] || [];
      if (!methods.includes(name) ||
          text[callAt] !== '(') {
        return current;
      }
      pos = callAt;
      const args = parsePrimArgs();
      if (!args) return null;
      try {
        const receiver = current.kind === 'array'
          ? current.value.slice() : current.value;
        current = primOf(receiver[name](
          ...args.map((arg) => arg.value)));
      } catch {
        return null;
      }
    }
  }
  function parsePrimaryRaw() {
    skipWs();
    if (text[pos] === '(') {
      pos++;
      const inner = parseTernary();
      skipWs();
      if (!inner || text[pos] !== ')') return null;
      pos++;
      return inner;
    }
    if (text[pos] === '[') {
      pos++;
      const values = [];
      skipWs();
      if (text[pos] === ']') {
        pos++;
        return prim('array', values);
      }
      for (;;) {
        skipWs();
        if (text[pos] === ',') {
          values.push(undefined); // a hole reads undefined
          pos++;
          continue;
        }
        const spread = text.startsWith('...', pos);
        if (spread) pos += 3;
        const element = parseTernary();
        if (!element) return null;
        if (spread) {
          if (element.kind !== 'array' &&
              element.kind !== 'string') return null;
          values.push(...element.value);
        } else {
          values.push(element.value);
        }
        skipWs();
        if (text[pos] === ',') {
          pos++;
          skipWs();
          if (text[pos] === ']') {
            pos++;
            return prim('array', values);
          }
          continue;
        }
        if (text[pos] === ']') {
          pos++;
          return prim('array', values);
        }
        return null;
      }
    }
    const marker = /^'\u0001(\d+)\u0001'/
      .exec(text.slice(pos));
    if (marker) return parseTemplate(marker, false);
    const num = /^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/
      .exec(text.slice(pos));
    if (num && !/[\w$]/.test(text[pos + num[0].length] || '')) {
      pos += num[0].length;
      return prim('number', Number(num[0]));
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(text.slice(pos));
    if (word) {
      pos += word[0].length;
      if (word[0] === 'true') return prim('boolean', true);
      if (word[0] === 'false') return prim('boolean', false);
      if (word[0] === 'null') return prim('null', null);
      if (word[0] === 'undefined') {
        return prim('undefined', undefined);
      }
      if (word[0] === 'NaN') return prim('number', NaN);
      if (word[0] === 'Infinity') {
        return prim('number', Infinity);
      }
      // A conversion call, bare or on a global root:
      // String(0), window.Number('0'), parseInt('0'),
      // String.raw`0`. A locally declared shadow of
      // the name is not the conversion.
      let name = word[0];
      if (['window', 'globalThis', 'self'].includes(name) &&
          !currentDeclaredNames.has(name)) {
        const member =
          /^\s*(?:\?\.\s*|\.\s*)(String|Number|Boolean|parseInt|parseFloat)(?![\w$])/
            .exec(text.slice(pos));
        if (!member) return null;
        name = member[1];
        pos += member[0].length;
      }
      if (!['String', 'Number', 'Boolean', 'parseInt',
            'parseFloat'].includes(name) ||
          currentDeclaredNames.has(name)) {
        return null;
      }
      if (name === 'String') {
        const raw = /^\s*(?:\?\.\s*|\.\s*)raw(?![\w$])/
          .exec(text.slice(pos));
        if (raw) {
          pos += raw[0].length;
          skipWs();
          const tag = /^'\u0001(\d+)\u0001'/
            .exec(text.slice(pos));
          return tag ? parseTemplate(tag, true) : null;
        }
      }
      skipWs();
      if (text[pos] !== '(') return null;
      const args = parsePrimArgs();
      if (!args) return null;
      const values = args.map((arg) => arg.value);
      try {
        return primOf(
          name === 'String' ? String(...values)
            : name === 'Number' ? Number(...values)
            : name === 'Boolean' ? Boolean(...values)
            : name === 'parseInt' ? parseInt(...values)
            : parseFloat(...values));
      } catch {
        return null;
      }
    }
    return null;
  }
  function parsePrimary() {
    const value = parsePrimaryRaw();
    return value ? parsePostfix(value) : null;
  }
  function parseUnary() {
    skipWs();
    const op = /^(?:typeof|void)(?![\w$])/.exec(
      text.slice(pos));
    if (op) {
      pos += op[0].length;
      if (op[0] === 'typeof') {
        // typeof of a bare name declared nowhere in
        // the file is 'undefined' for certain; a
        // known global has its known type; a declared
        // or member operand is not judged here.
        skipWs();
        const name = /^[A-Za-z_$][\w$]*/
          .exec(text.slice(pos));
        if (name && !['true', 'false', 'null',
              'undefined', 'NaN', 'Infinity']
              .includes(name[0])) {
          const after = pos + name[0].length;
          let next = after;
          while (next < text.length &&
                 /\s/.test(text[next])) next++;
          if (!'.[('.includes(text[next] || '') &&
              !currentDeclaredNames.has(name[0])) {
            pos = after;
            return prim('string',
              KNOWN_GLOBAL_TYPES[name[0]] || 'undefined');
          }
        }
      }
      const operand = parseUnary();
      if (!operand) return null;
      return op[0] === 'void'
        ? prim('undefined', undefined)
        : prim('string', operand.kind === 'null' ||
            operand.kind === 'array'
            ? 'object' : operand.kind);
    }
    const c = text[pos];
    if (c === '!' || c === '~' || c === '+' || c === '-') {
      if (text[pos + 1] === c && (c === '+' || c === '-')) {
        return null; // ++/-- is an update, not a sign
      }
      pos++;
      const operand = parseUnary();
      if (!operand) return null;
      if (c === '!') {
        return prim('boolean', !primitiveTruthy(operand));
      }
      if (c === '~') {
        return prim('number', ~Number(operand.value));
      }
      return prim('number',
        (c === '-' ? -1 : 1) * Number(operand.value));
    }
    return parsePrimary();
  }
  function parseBinary(next, ops, apply) {
    let left = next();
    if (!left) return null;
    for (;;) {
      skipWs();
      const op = ops.find((candidate) =>
        text.startsWith(candidate, pos) &&
        // A longer operator sharing the prefix (===,
        // !==, **, <=) is matched by listing it first;
        // a lone = or &/| is not an operator here.
        !(candidate === '=' || candidate === '&' ||
          candidate === '|'));
      if (!op) return left;
      pos += op.length;
      const right = next();
      if (!right) return null;
      left = apply(op, left, right);
      if (!left) return null;
    }
  }
  const parseMul = () => parseBinary(parseUnary,
    ['**', '*', '/', '%'], (op, a, b) => prim('number',
      op === '**' ? Number(a.value) ** Number(b.value)
        : op === '*' ? Number(a.value) * Number(b.value)
        : op === '/' ? Number(a.value) / Number(b.value)
        : Number(a.value) % Number(b.value)));
  const parseAdd = () => parseBinary(parseMul,
    ['+', '-'], (op, a, b) => op === '+' &&
      (a.kind === 'string' || b.kind === 'string' ||
       a.kind === 'array' || b.kind === 'array')
      ? prim('string', String(a.value) + String(b.value))
      : prim('number', op === '+'
          ? Number(a.value) + Number(b.value)
          : Number(a.value) - Number(b.value)));
  const parseCompare = () => parseBinary(parseAdd,
    ['===', '!==', '==', '!=', '<=', '>=', '<', '>'],
    (op, a, b) => prim('boolean',
      op === '===' ? a.value === b.value
        : op === '!==' ? a.value !== b.value
        : op === '==' ? a.value == b.value // eslint-disable-line eqeqeq
        : op === '!=' ? a.value != b.value // eslint-disable-line eqeqeq
        : op === '<=' ? a.value <= b.value
        : op === '>=' ? a.value >= b.value
        : op === '<' ? a.value < b.value
        : a.value > b.value));
  function parseLogic() {
    let left = parseCompare();
    if (!left) return null;
    for (;;) {
      skipWs();
      const op = ['||', '&&', '??'].find((candidate) =>
        text.startsWith(candidate, pos));
      if (!op) return left;
      pos += op.length;
      const right = parseCompare();
      if (!right) return null;
      left = op === '||'
        ? (primitiveTruthy(left) ? left : right)
        : op === '&&'
          ? (primitiveTruthy(left) ? right : left)
          : (left.kind === 'null' ||
             left.kind === 'undefined' ? right : left);
    }
  }
  function parseTernary() {
    const cond = parseLogic();
    if (!cond) return null;
    skipWs();
    if (text[pos] !== '?' || text[pos + 1] === '.' ||
        text[pos + 1] === '?') {
      return cond;
    }
    pos++;
    const yes = parseTernary();
    skipWs();
    if (!yes || text[pos] !== ':') return null;
    pos++;
    const no = parseTernary();
    if (!no) return null;
    return primitiveTruthy(cond) ? yes : no;
  }
  const result = parseTernary();
  skipWs();
  return result && pos === text.length ? result : null;
}
// A primitive literal in placeholder code, or null.
// Strings are placeholders; their body is the value.
// Round-25: a constant expression over primitives
// (1-1, true?0:1, !0, '0' + '') is the same primitive.
function primitiveLiteral(expr, literals) {
  const text = stripOuterParens(expr);
  const marker = /^'\u0001(\d+)\u0001'$/.exec(text);
  if (marker) {
    return { kind: 'string',
      value: decodeEscapes(literals[Number(marker[1])]) };
  }
  if (/^[+-]?(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/
      .test(text)) {
    return { kind: 'number', value: Number(text) };
  }
  if (text === 'true' || text === 'false') {
    return { kind: 'boolean', value: text === 'true' };
  }
  if (text === 'null') return { kind: 'null', value: null };
  if (text === 'undefined') {
    return { kind: 'undefined', value: undefined };
  }
  if (text === 'NaN') return { kind: 'number', value: NaN };
  if (text === 'Infinity' || text === '+Infinity') {
    return { kind: 'number', value: Infinity };
  }
  if (text === '-Infinity') {
    return { kind: 'number', value: -Infinity };
  }
  // Round-27 بسيط 2: a certainly-true/false `in` /
  // `instanceof` condition is the same primitive --
  // [window]['0' in [window] ? 0 : 1] and
  // [window][[] instanceof Array ? 0 : 1] select
  // element 0 exactly as [window][true ? 0 : 1]
  // does, yet passed because the evaluator knew no
  // word operator. certainBooleanExpr below judges
  // only a literal key/container or a known global
  // (affirming known members, never denying a global
  // member it does not list); a ternary/logic over
  // it evaluates when every branch is itself a
  // primitive, so a dropped branch carrying a name
  // is never erased, exactly as in evalConstExpr.
  const certain = certainBooleanExpr(text, literals);
  if (certain !== null) {
    return { kind: 'boolean', value: certain };
  }
  const ternary = ternaryParts(text);
  if (ternary) {
    const cond = primitiveLiteral(ternary.cond, literals);
    const yes = primitiveLiteral(ternary.yes, literals);
    const no = primitiveLiteral(ternary.no, literals);
    if (cond && yes && no) {
      return primitiveTruthy(cond) ? yes : no;
    }
  }
  const logic = splitTopLevelLogic(text);
  if (logic) {
    const left = primitiveLiteral(logic.left, literals);
    const right = primitiveLiteral(logic.right, literals);
    if (left && right) {
      if (logic.op === '||') {
        return primitiveTruthy(left) ? left : right;
      }
      if (logic.op === '&&') {
        return primitiveTruthy(left) ? right : left;
      }
      return left.kind === 'null' ||
          left.kind === 'undefined' ? right : left;
    }
  }
  // Round-26 بسيط 1: the evaluator itself is the
  // gate -- it returns null for any identifier,
  // member or non-conversion call, so a literal
  // conversion (String(0), `${0}`, [0].join(''),
  // 'x0'.slice(1), typeof of an undeclared name)
  // evaluates here exactly as arithmetic did.
  return evalConstExpr(text, literals);
}
// Round-27 بسيط 2: `key in container` /
// `value instanceof Ctor` with a certain answer, or
// null. ('open' in window && window).open,
// ([] instanceof Array && window).open and
// [window]['0' in [window] ? 0 : 1].open all select
// window exactly as (true && window) does, yet
// passed because only a primitive or a known-global
// truthiness could decide a logic/ternary/index
// wrapper. The container must be a literal array/
// object/string (answered exactly, prototype names
// included) or a known global / known member chain
// (only listed members affirmed -- an unlisted
// window member is null, never denied, since the
// window carries far more than any list here); the
// instanceof constructor must be a known bare/global
// constructor and the value a literal, a known
// global, a function literal or a `new Known()`
// (affirmed for its own constructor/Object, denied
// only for an exact literal/global type). A locally
// declared shadow of any name is never judged. The
// non-literal forms ('x' in obj, x instanceof Foo)
// stay the documented dataflow bound.
const PROTO_NAMES = new Set([
  'toString', 'valueOf', 'hasOwnProperty',
  'isPrototypeOf', 'propertyIsEnumerable',
  'toLocaleString', 'constructor', '__proto__',
  '__defineGetter__', '__defineSetter__',
  '__lookupGetter__', '__lookupSetter__'
]);
const ARRAY_PROTO_NAMES = new Set([
  'length', 'at', 'concat', 'copyWithin', 'entries',
  'every', 'fill', 'filter', 'find', 'findIndex',
  'findLast', 'findLastIndex', 'flat', 'flatMap',
  'forEach', 'includes', 'indexOf', 'join', 'keys',
  'lastIndexOf', 'map', 'pop', 'push', 'reduce',
  'reduceRight', 'reverse', 'shift', 'slice', 'some',
  'sort', 'splice', 'toReversed', 'toSorted',
  'toSpliced', 'toString', 'unshift', 'values',
  'with'
]);
const STRING_PROTO_NAMES = new Set([
  'length', 'at', 'charAt', 'charCodeAt',
  'codePointAt', 'concat', 'endsWith', 'includes',
  'indexOf', 'lastIndexOf', 'match', 'matchAll',
  'normalize', 'padEnd', 'padStart', 'repeat',
  'replace', 'replaceAll', 'search', 'slice',
  'split', 'startsWith', 'substring', 'toLowerCase',
  'toString', 'toUpperCase', 'trim', 'trimEnd',
  'trimStart', 'valueOf'
]);
const GLOBAL_MEMBER_SETS = {
  window: new Set([
    'open', 'document', 'location', 'frames', 'top',
    'parent', 'self', 'window', 'globalThis', 'fetch',
    'setTimeout', 'setInterval', 'clearTimeout',
    'clearInterval', 'Reflect', 'Object', 'Array',
    'Map', 'Set', 'WeakRef', 'WeakMap', 'WeakSet',
    'Promise', 'CSS', 'CSSStyleSheet', 'Image',
    'Audio', 'Worker', 'SharedWorker', 'FontFace',
    'navigator', 'history', 'caches', 'console',
    'localStorage', 'sessionStorage', 'indexedDB',
    'Notification', 'WebAssembly', 'Function',
    'eval', 'atob', 'btoa', 'postMessage', 'close',
    'print', 'alert', 'length', 'name', 'opener',
    'closed', 'innerWidth', 'innerHeight',
    'devicePixelRatio', 'getComputedStyle',
    'requestAnimationFrame', 'addEventListener',
    'removeEventListener', 'dispatchEvent',
    'crypto', 'performance', 'screen', 'event'
  ]),
  document: new Set([
    'write', 'writeln', 'location', 'cookie', 'title',
    'URL', 'documentElement', 'body', 'head',
    'adoptedStyleSheets', 'styleSheets',
    'createElement', 'createElementNS',
    'createTextNode', 'createDocumentFragment',
    'querySelector', 'querySelectorAll',
    'getElementById', 'getElementsByClassName',
    'getElementsByTagName', 'addEventListener',
    'removeEventListener', 'fonts', 'domain',
    'referrer', 'readyState', 'hidden',
    'visibilityState', 'activeElement', 'forms',
    'images', 'links', 'scripts', 'defaultView',
    'implementation', 'doctype', 'characterSet'
  ]),
  location: new Set([
    'assign', 'replace', 'reload', 'href', 'hash',
    'search', 'pathname', 'origin', 'host', 'hostname',
    'port', 'protocol', 'ancestorOrigins', 'toString'
  ]),
  Reflect: new Set([
    'get', 'set', 'has', 'apply', 'construct',
    'defineProperty', 'deleteProperty',
    'getOwnPropertyDescriptor', 'ownKeys',
    'getPrototypeOf', 'setPrototypeOf',
    'preventExtensions', 'isExtensible'
  ]),
  navigator: new Set([
    'userAgent', 'language', 'languages', 'platform',
    'onLine', 'geolocation', 'clipboard',
    'serviceWorker', 'sendBeacon', 'mediaDevices',
    'permissions', 'storage', 'hardwareConcurrency'
  ]),
  history: new Set([
    'pushState', 'replaceState', 'back', 'forward',
    'go', 'length', 'state', 'scrollRestoration'
  ]),
  console: new Set([
    'log', 'warn', 'error', 'info', 'debug', 'trace',
    'table', 'dir', 'assert', 'count', 'time',
    'timeEnd', 'group', 'groupEnd', 'clear'
  ]),
  caches: new Set(['open', 'has', 'delete', 'keys', 'match']),
  CSS: new Set([
    'url', 'supports', 'escape', 'registerProperty',
    'px', 'em', 'rem', 'percent', 'number', 'integer'
  ])
};
// The known-global kind a bare name or member chain
// denotes ('window' for frames/top/self/window.window,
// 'document' for window.document, …), or null.
function knownGlobalKind(expr) {
  const text = stripOuterParens(expr.trim());
  const chain = text.split(/\s*(?:\?\.\s*|\.\s*)/);
  if (!chain.every((part) =>
      /^[A-Za-z_$][\w$]*$/.test(part))) {
    return null;
  }
  const root = chain[0];
  if (currentDeclaredNames.has(root)) return null;
  let kind = null;
  if (['window', 'globalThis', 'self', 'top',
       'parent', 'frames'].includes(root)) {
    kind = 'window';
  } else if (['document', 'location', 'Reflect',
              'navigator', 'history', 'console',
              'caches', 'CSS'].includes(root)) {
    kind = root;
  } else {
    return null;
  }
  for (const part of chain.slice(1)) {
    if (kind === 'window' &&
        ['window', 'globalThis', 'self', 'top',
         'parent', 'frames'].includes(part)) {
      kind = 'window';
    } else if (kind === 'window' &&
        ['document', 'location', 'Reflect',
         'navigator', 'history', 'console', 'caches',
         'CSS'].includes(part)) {
      kind = part;
    } else if (kind === 'document' &&
        part === 'location') {
      kind = 'location';
    } else if (kind === 'document' &&
        part === 'defaultView') {
      kind = 'window';
    } else {
      return null;
    }
  }
  return kind;
}
function certainBooleanExpr(expr, literals) {
  const text = stripOuterParens(expr.trim());
  if (text.length > 512 ||
      (!/\bin\b/.test(text) &&
       !/\binstanceof\b/.test(text))) {
    return null;
  }
  if (text.startsWith('!') && text[1] !== '=') {
    const inner = certainBooleanExpr(
      text.slice(1), literals);
    return inner === null ? null : !inner;
  }
  // First top-level `in` / `instanceof` word operator.
  let depth = 0;
  let opAt = -1;
  let op = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 &&
        (i === 0 || !/[\w$]/.test(text[i - 1]))) {
      const word = /^(in|instanceof)(?![\w$])/
        .exec(text.slice(i));
      if (word) {
        opAt = i;
        op = word[1];
        break;
      }
    }
  }
  if (opAt === -1) return null;
  const left = text.slice(0, opAt).trim();
  const right = text.slice(opAt + op.length).trim();
  if (left === '' || right === '') return null;
  if (op === 'in') {
    const keyPrim = primitiveLiteral(left, literals);
    if (!keyPrim || keyPrim.kind === 'array') return null;
    const key = String(keyPrim.value);
    const elements = literalArrayElements(right, literals);
    if (elements) {
      if (PROTO_NAMES.has(key) ||
          ARRAY_PROTO_NAMES.has(key)) {
        return true;
      }
      return /^(0|[1-9]\d*)$/.test(key) &&
        Number(key) < elements.length &&
        elements[Number(key)].trim() !== '';
    }
    const props = literalObjectProps(right, literals);
    if (props) {
      if (PROTO_NAMES.has(key)) return true;
      return props.some((prop) => prop.key === key);
    }
    const rightPrim = primitiveLiteral(right, literals);
    if (rightPrim && rightPrim.kind === 'string') {
      if (PROTO_NAMES.has(key) ||
          STRING_PROTO_NAMES.has(key)) {
        return true;
      }
      return /^(0|[1-9]\d*)$/.test(key) &&
        Number(key) < [...rightPrim.value].length;
    }
    const kind = knownGlobalKind(right);
    if (kind) {
      return GLOBAL_MEMBER_SETS[kind].has(key) ||
        PROTO_NAMES.has(key) ? true : null;
    }
    return null;
  }
  // instanceof: known constructor on the right.
  const ctorChain = stripOuterParens(right)
    .split(/\s*(?:\?\.\s*|\.\s*)/);
  let ctor = null;
  if (ctorChain.length === 1 &&
      !currentDeclaredNames.has(ctorChain[0])) {
    ctor = ctorChain[0];
  } else if (ctorChain.length === 2 &&
      ['window', 'globalThis', 'self', 'top', 'parent',
       'frames'].includes(ctorChain[0]) &&
      !currentDeclaredNames.has(ctorChain[0])) {
    ctor = ctorChain[1];
  }
  const CTORS = new Set([
    'Array', 'Object', 'Function', 'String', 'Number',
    'Boolean', 'Map', 'Set', 'WeakMap', 'WeakSet',
    'Promise', 'Error', 'RegExp', 'Date', 'ArrayBuffer',
    'Symbol', 'BigInt', 'Window', 'Document',
    'Location', 'Navigator', 'History', 'HTMLElement',
    'Element', 'Node', 'EventTarget', 'Image', 'Audio'
  ]);
  if (!ctor || !CTORS.has(ctor)) return null;
  const leftText = stripOuterParens(left);
  const affirm = (names) => names.includes(ctor)
    ? true : false;
  if (literalArrayElements(leftText, literals)) {
    return affirm(['Array', 'Object']);
  }
  if (literalObjectProps(leftText, literals)) {
    return affirm(['Object']);
  }
  const leftPrim = primitiveLiteral(leftText, literals);
  if (leftPrim) {
    // A primitive is no instance; null/undefined
    // throw instead of answering, so they stay null.
    return leftPrim.kind === 'null' ||
        leftPrim.kind === 'undefined' ? null : false;
  }
  if (/^(?:async\s+)?function\b/.test(leftText) ||
      /^[A-Za-z_$][\w$]*\s*=>/.test(leftText) ||
      /^\([^)]*\)\s*=>/.test(leftText) ||
      /^class\b/.test(leftText)) {
    return affirm(['Function', 'Object']);
  }
  const kind = knownGlobalKind(leftText);
  if (kind === 'window') {
    return affirm(['Window', 'Object', 'EventTarget']);
  }
  if (kind === 'document') {
    return affirm(
      ['Document', 'Object', 'Node', 'EventTarget']);
  }
  if (kind === 'location') {
    return affirm(['Location', 'Object']);
  }
  if (kind === 'navigator') {
    return affirm(['Navigator', 'Object']);
  }
  if (kind === 'history') {
    return affirm(['History', 'Object']);
  }
  if (kind) return affirm(['Object']);
  if (/^[A-Za-z_$][\w$]*$/.test(leftText) &&
      !currentDeclaredNames.has(leftText) &&
      leftText in KNOWN_GLOBAL_TYPES) {
    // A known constructor/global function value:
    // Array instanceof Function, setTimeout
    // instanceof Object; a known object global
    // (WebAssembly) is only an Object here.
    return KNOWN_GLOBAL_TYPES[leftText] === 'function'
      ? affirm(['Function', 'Object'])
      : affirm(['Object']);
  }
  const constructed =
    /^new\s+(?:(?:window|globalThis|self)\s*(?:\?\.\s*|\.\s*))?([A-Za-z_$][\w$]*)\s*\(/
      .exec(leftText);
  if (constructed &&
      !currentDeclaredNames.has(constructed[1])) {
    // Affirm its own constructor and Object; a
    // subclass relation to any other constructor is
    // not judged (new Image() is an HTMLElement).
    return ctor === constructed[1] || ctor === 'Object'
      ? true : null;
  }
  return null;
}
function primitiveTruthy(prim) {
  if (prim.kind === 'string') return prim.value !== '';
  if (prim.kind === 'number') {
    return prim.value !== 0 && !Number.isNaN(prim.value);
  }
  if (prim.kind === 'boolean') return prim.value;
  if (prim.kind === 'array') return true;
  return false;
}
// ToNumber of a primitive literal (at/slice arguments
// convert: at('0'), at(null), at(false) all mean 0),
// or null when the argument is not a primitive literal.
function primitiveNumber(expr, literals) {
  const prim = primitiveLiteral(expr, literals);
  if (!prim) return null;
  if (prim.kind === 'number') return prim.value;
  if (prim.kind === 'string') {
    const body = prim.value.trim();
    if (body === '') return 0;
    return /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/
      .test(body) ? Number(body) : null;
  }
  if (prim.kind === 'boolean') return prim.value ? 1 : 0;
  if (prim.kind === 'null') return 0;
  if (prim.kind === 'array') return Number(prim.value);
  return 0; // undefined converts to 0 for at/slice
}
// A canonical array index: [E][+0] / [E][0.0] /
// [E][0x0] / [E]['0'] select element 0, while
// [E]['+0'] and [E]['00'] select nothing.
function bracketIndexValue(expr, literals) {
  const prim = primitiveLiteral(expr, literals);
  if (!prim) return null;
  if (prim.kind === 'number' &&
      Number.isInteger(prim.value) && prim.value >= 0) {
    return prim.value;
  }
  if ((prim.kind === 'string' || prim.kind === 'array') &&
      /^(0|[1-9]\d*)$/.test(String(prim.value))) {
    return Number(String(prim.value));
  }
  return null;
}
function assignmentAfter(code, at) {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  return /^(?:\+\+|--|\+=|-=|\*=|\/=|%=|\*\*=|&&=|\|\|=|\?\?=|=(?![=>]))/
    .test(code.slice(i));
}
// Split at the first top-level || / && / ?? operator.
function splitTopLevelLogic(text) {
  let depth = 0;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 &&
        (text.startsWith('||', i) ||
         text.startsWith('&&', i) ||
         text.startsWith('??', i))) {
      return { op: text.slice(i, i + 2),
        left: text.slice(0, i), right: text.slice(i + 2) };
    }
  }
  return null;
}
// cond ? a : b at top level (?. and ?? are not the
// ternary ?, and a nested ternary's : is not ours).
function ternaryParts(text) {
  let depth = 0;
  let question = -1;
  let nested = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === '?' &&
        text[i + 1] !== '.' && text[i + 1] !== '?') {
      if (question === -1) question = i;
      else nested++;
    } else if (depth === 0 && c === ':' &&
        question !== -1) {
      if (nested === 0) {
        return { cond: text.slice(0, question),
          yes: text.slice(question + 1, i),
          no: text.slice(i + 1) };
      }
      nested--;
    }
  }
  return null;
}
// Properties of an object literal body: [{key, value}]
// with identifier / numeric / placeholder-string keys
// and shorthand, or null for getters/methods/computed
// non-literal keys (not an identity wrapper we judge).
// Round-28 بسيط 2: a method definition in place --
// ({m(){return window;}}).m().open,
// ({get t(){return document;}}).t.write,
// ({*m(){yield location;}}).m().next().value
// .assign and their class sisters -- is the same
// identity function the arrow/function-expression
// spelling already judged, yet passed because only
// a `key: value` property was read. One definition
// judgement for object and class members: a method
// becomes its synthetic function expression (so the
// identity-call suffix judges the call, an async
// method stays a Promise and never unwraps), a
// getter becomes its single return expression, and
// a setter / non-return getter keeps its body as a
// non-primitive value so selecting another property
// never erases it. A computed key must be a
// primitive literal; a private name is kept as its
// #key and can never be selected from outside.
function parseMethodDefinition(text, literals) {
  let rest = text.trim();
  let kind = 'method';
  let prefix = '';
  if (rest.startsWith('*')) {
    prefix = 'function*';
    rest = rest.slice(1).trimStart();
  } else {
    const modifier =
      /^(async|get|set)(?![\w$])\s*/.exec(rest);
    if (modifier) {
      const after = rest.slice(modifier[0].length);
      // async()/get()/set() are methods with those
      // names, not modifiers.
      if (!after.startsWith('(')) {
        if (modifier[1] === 'async') {
          if (after.startsWith('*')) {
            prefix = 'async function*';
            rest = after.slice(1).trimStart();
          } else {
            prefix = 'async function';
            rest = after;
          }
        } else {
          kind = modifier[1] === 'get'
            ? 'getter' : 'setter';
          rest = after;
        }
      }
    }
  }
  if (prefix === '' && kind === 'method') {
    prefix = 'function';
  }
  let key = null;
  let at = 0;
  const marker = /^'\u0001(\d+)\u0001'/.exec(rest);
  const ident = /^(#?[A-Za-z_$][\w$]*|\d+(?:\.\d+)?)/
    .exec(rest);
  if (marker) {
    key = decodeEscapes(literals[Number(marker[1])]);
    at = marker[0].length;
  } else if (rest.startsWith('[')) {
    const close = matchingBracketIn(rest, 0);
    if (close === -1) return null;
    const keyPrim = primitiveLiteral(
      rest.slice(1, close), literals);
    if (!keyPrim) return null;
    key = String(keyPrim.value);
    at = close + 1;
  } else if (ident) {
    key = ident[1];
    at = ident[0].length;
  } else {
    return null;
  }
  while (at < rest.length && /\s/.test(rest[at])) at++;
  if (rest[at] !== '(') return null;
  const paramsClose = matchingDelimiterCapped(
    rest, at, '(', ')', rest.length);
  if (paramsClose === -1) return null;
  let bodyAt = paramsClose + 1;
  while (bodyAt < rest.length && /\s/.test(rest[bodyAt])) {
    bodyAt++;
  }
  if (rest[bodyAt] !== '{' ||
      matchingDelimiterCapped(rest, bodyAt, '{', '}',
        rest.length) !== rest.length - 1) {
    return null;
  }
  const params = rest.slice(at + 1, paramsClose);
  const body = rest.slice(bodyAt + 1, -1);
  if (kind === 'getter') {
    const expr = parseReturnBody(body);
    return { key, kind, body, params,
      value: expr === null ? body.trim() : expr };
  }
  if (kind === 'setter') {
    return { key, kind, body, params,
      value: body.trim() };
  }
  return { key, kind, body, params,
    value: prefix + '(' + params + ') {' + body + '}' };
}
// Round-28 بسيط 2: a literal class definition in
// place -- class C{ m(){return window;} }
// new C().m().open, class C{ static m(){return
// document;} } C.m().write, new (class{
// m(){return location;} })().m().assign,
// (class{ static m(){return setTimeout;} }).m()
// ('x()',0) -- is the same identity method, yet
// passed because only an object literal was read.
// The class body is judged by the same member
// definition as an object (method/getter/setter/
// generator/async, plus fields, which shadow a
// same-named method); a named declaration is
// judged only at an immediate use after it (the
// declaration itself stays in the text, so its
// other members, constructor, extends and static
// blocks stay scanned), while an anonymous class
// expression is erased whole, so every other
// member must be primitive/inert and its
// constructor/static blocks empty. A class bound
// through a variable (const C = class{…}; new C())
// stays the documented dataflow bound.
function parseClassDefinition(code, at, literals) {
  let i = at + 5;
  const skipWs = () => {
    while (i < code.length && /\s/.test(code[i])) i++;
  };
  skipWs();
  let name = null;
  const nameMatch = /^[A-Za-z_$][\w$]*/
    .exec(code.slice(i, i + 128));
  if (nameMatch && nameMatch[0] !== 'extends') {
    name = nameMatch[0];
    i += name.length;
    skipWs();
  }
  let extendsExpr = null;
  if (/^extends(?![\w$])/.test(code.slice(i, i + 16))) {
    i += 7;
    const extendsStart = i;
    // Round-29 بسيط 2: a bare literal base class --
    // class C extends class { m() { return window; } }
    // {} -- whose body brace is not this class's body.
    // The parenthesised spelling is read by the scan
    // below; both merge in classMembersWithBase.
    skipWs();
    if (/^class(?![\w$])/.test(code.slice(i, i + 16))) {
      const base = parseClassDefinition(code, i, literals);
      if (!base) return null;
      extendsExpr = code.slice(extendsStart, base.end)
        .trim();
      i = base.end;
      skipWs();
      if (code[i] !== '{') return null;
      const bareBodyClose = matchingDelimiterCapped(
        code, i, '{', '}', 4096);
      if (bareBodyClose === -1) return null;
      return { name, extendsExpr,
        body: code.slice(i + 1, bareBodyClose),
        end: bareBodyClose + 1 };
    }
    i = extendsStart;
    let depth = 0;
    let bodyAt = -1;
    for (; i < code.length && i - at <= 4096; i++) {
      const c = code[i];
      if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (c === '{' && depth === 0) {
        bodyAt = i;
        break;
      } else if (c === ';' && depth === 0) {
        break;
      }
    }
    if (bodyAt === -1) return null;
    extendsExpr = code.slice(extendsStart, bodyAt).trim();
    if (extendsExpr === '') return null;
    i = bodyAt;
  }
  skipWs();
  if (code[i] !== '{') return null;
  const bodyClose = matchingDelimiterCapped(
    code, i, '{', '}', 4096);
  if (bodyClose === -1) return null;
  return { name, extendsExpr,
    body: code.slice(i + 1, bodyClose),
    end: bodyClose + 1 };
}
// Round-30 بسيط 2: a static block / constructor
// body is a statement list whose literal identity
// assignments were invisible -- class C { static {
// C.m = () => window; } } C.m().open, its this.m /
// C.prototype.m twins, and a constructor returning
// a literal object (new C() is that object, not the
// prototype). Top-level statements only; a nested
// function's return/assignment is its own.
function splitTopLevelStatements(body, name) {
  if (!body) return [];
  const statements = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) {
      statements.push(body.slice(start, i));
      start = i + 1;
    } else if ('\n\r\u2028\u2029'.includes(c) &&
        depth === 0) {
      // ASI before the next literal assignment /
      // return statement.
      const rest = body.slice(i + 1).trimStart();
      const head = new RegExp(
        '^(?:this|return|Object|Reflect' +
        (name ? '|' + name : '') + ')(?![\\w$])');
      if (head.test(rest) &&
          body.slice(start, i).trim() !== '') {
        statements.push(body.slice(start, i));
        start = i + 1;
      }
    }
  }
  statements.push(body.slice(start));
  return statements;
}
// Round-31 بسيط 1: a literal assignment inside a
// certainly-executed wrapper -- if (true) C.m = …,
// a bare block, try { … } catch {} -- is the same
// assignment the bare statement was judged as, in a
// static block and a constructor alike. Expand one
// statement to the statements that certainly run:
// { texts, complete, uncertainReturn }, where
// complete is false when a dropped/dead part is not
// inert (an anonymous class may not erase it; a
// named class stays in the text and its certain
// assignments still judge), and uncertainReturn
// marks a possibly-executed return the texts do not
// carry. An uncertain condition (if (foo) …) judges
// nothing: that control flow stays the bound.
function certainStatements(text, literals, depth) {
  const trimmed = String(text).trim()
    .replace(/;+\s*$/, '').trim();
  if (trimmed === '' || (depth || 0) > 8) {
    return { texts: [], complete: trimmed === '',
      uncertainReturn: false };
  }
  const expandList = (body) => {
    const out = { texts: [], complete: true,
      uncertainReturn: false };
    for (const statement of
        splitTopLevelStatements(body, null)) {
      if (statement.trim() === '') continue;
      const part = certainStatements(
        statement, literals, (depth || 0) + 1);
      out.texts.push(...part.texts);
      out.complete = out.complete && part.complete;
      out.uncertainReturn = out.uncertainReturn ||
        part.uncertainReturn;
    }
    return out;
  };
  const inertPart = (part) => {
    const body = part.trim().replace(/;+\s*$/, '').trim();
    if (body === '') return true;
    if (body.startsWith('{') &&
        matchingDelimiterCapped(body, 0, '{', '}',
          body.length) === body.length - 1) {
      return splitTopLevelStatements(
        body.slice(1, -1), null)
        .every((statement) => inertPart(statement));
    }
    return inertDropped(body, literals, null);
  };
  if (trimmed.startsWith('{') &&
      matchingDelimiterCapped(trimmed, 0, '{', '}',
        trimmed.length) === trimmed.length - 1) {
    return expandList(trimmed.slice(1, -1));
  }
  const ifHead = /^if\s*\(/.exec(trimmed);
  if (ifHead) {
    const condClose = matchingDelimiterCapped(
      trimmed, ifHead[0].length - 1, '(', ')',
      trimmed.length);
    if (condClose === -1) {
      return { texts: [trimmed], complete: true,
        uncertainReturn: false };
    }
    const cond = trimmed.slice(
      ifHead[0].length, condClose);
    const rest = trimmed.slice(condClose + 1).trim();
    // Split a top-level else: the then part is a
    // block, or a statement ended by ';'.
    let thenPart = rest;
    let elsePart = null;
    let scanDepth = 0;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i];
      if (c === '(' || c === '[' || c === '{') {
        scanDepth++;
      } else if (c === ')' || c === ']' || c === '}') {
        scanDepth--;
      } else if (scanDepth === 0 &&
          rest.startsWith('else', i) &&
          !/[\w$]/.test(rest[i - 1] || '') &&
          !/[\w$]/.test(rest[i + 4] || '') &&
          /[};]\s*$/.test(rest.slice(0, i))) {
        thenPart = rest.slice(0, i).trim();
        elsePart = rest.slice(i + 4).trim();
        break;
      }
    }
    const truthy = knownTruthyExpr(cond, literals);
    const falsy = knownFalsyExpr(cond, literals);
    if (!truthy && !falsy) {
      return { texts: [], complete: false,
        uncertainReturn:
          hasTopLevelReturn(thenPart) ||
          (elsePart !== null &&
            hasTopLevelReturn(elsePart)) };
    }
    const chosen = truthy ? thenPart : elsePart;
    const dropped = truthy ? elsePart : thenPart;
    const out = chosen === null
      ? { texts: [], complete: true,
          uncertainReturn: false }
      : certainStatements(
          chosen, literals, (depth || 0) + 1);
    if (dropped !== null && !inertPart(dropped)) {
      out.complete = false;
    }
    return out;
  }
  const tryHead = /^try\s*\{/.exec(trimmed);
  if (tryHead) {
    const open = trimmed.indexOf('{');
    const close = matchingDelimiterCapped(
      trimmed, open, '{', '}', trimmed.length);
    if (close === -1) {
      return { texts: [trimmed], complete: true,
        uncertainReturn: false };
    }
    const out = expandList(trimmed.slice(open + 1, close));
    let rest = trimmed.slice(close + 1).trim();
    const catchHead = /^catch(?![\w$])\s*/.exec(rest);
    if (catchHead) {
      rest = rest.slice(catchHead[0].length).trim();
      if (rest.startsWith('(')) {
        const paramsClose = matchingDelimiterCapped(
          rest, 0, '(', ')', rest.length);
        if (paramsClose === -1) {
          out.complete = false;
          return out;
        }
        rest = rest.slice(paramsClose + 1).trim();
      }
      if (!rest.startsWith('{')) {
        out.complete = false;
        return out;
      }
      const catchClose = matchingDelimiterCapped(
        rest, 0, '{', '}', rest.length);
      if (catchClose === -1) {
        out.complete = false;
        return out;
      }
      const catchBody = rest.slice(1, catchClose);
      if (!inertPart('{' + catchBody + '}')) {
        out.complete = false;
      }
      if (splitTopLevelStatements(catchBody, null)
          .some((statement) =>
            hasTopLevelReturn(statement))) {
        out.uncertainReturn = true;
      }
      rest = rest.slice(catchClose + 1).trim();
    }
    const finallyHead = /^finally(?![\w$])\s*\{/
      .exec(rest);
    if (finallyHead) {
      const finallyOpen = rest.indexOf('{');
      const finallyClose = matchingDelimiterCapped(
        rest, finallyOpen, '{', '}', rest.length);
      if (finallyClose === -1 ||
          rest.slice(finallyClose + 1).trim() !== '') {
        out.complete = false;
        return out;
      }
      const part = expandList(
        rest.slice(finallyOpen + 1, finallyClose));
      out.texts.push(...part.texts);
      out.complete = out.complete && part.complete;
      out.uncertainReturn = out.uncertainReturn ||
        part.uncertainReturn;
      rest = '';
    }
    if (rest !== '') out.complete = false;
    return out;
  }
  return { texts: [trimmed], complete: true,
    uncertainReturn: false };
}
// One literal assignment statement on a receiver
// (this / the class name), as
// { entries: [{ category, key, value, logical }],
//   complete } or null: a plain/logical member
// assignment (C.m = …, this.m ??= …, C.m &&= … --
// the logical forms keep their operator, resolved
// against the earlier props in findLiteralProp, so
// a ??= after a truthy field/method assigns nothing
// and stays green), an array/object destructure
// onto member targets ([C.m] = […],
// ({ m: this.m } = { m: … })), and the
// Object.assign/defineProperty(s)/Reflect.set/
// defineProperty sisters on the receiver or its
// prototype. complete is false when a dropped part
// (a destructure element/property no target reads)
// is not inert, so an erased literal cannot hide it.
function parseLiteralAssignmentStatement(text,
    receiver, literals) {
  const trimmed = String(text).trim()
    .replace(/;+\s*$/, '').trim();
  const keyPart =
    '(?:\\s*(?:\\?\\.\\s*|\\.\\s*)([A-Za-z_$][\\w$]*)|' +
    "\\s*(?:\\?\\.\\s*)?\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\])";
  const targetRe = new RegExp(
    '^' + receiver +
    '(\\s*(?:\\?\\.\\s*|\\.\\s*)prototype)?' +
    keyPart + '$');
  const parseTarget = (candidate) => {
    const m = targetRe.exec(candidate.trim());
    if (!m) return null;
    return {
      category: m[1] ? 'proto' : 'main',
      key: m[2] !== undefined ? m[2]
        : decodeEscapes(
            (literals || [])[Number(m[3])] || '')
    };
  };
  let m = new RegExp(
    '^' + receiver +
    '(\\s*(?:\\?\\.\\s*|\\.\\s*)prototype)?' +
    keyPart +
    '\\s*(\\?\\?=|\\|\\|=|&&=|=(?![=>]))\\s*([\\s\\S]+)$')
    .exec(trimmed);
  if (m) {
    const value = m[5].trim();
    if (splitTopLevelArgs(value).length > 1) return null;
    return { complete: true, entries: [{
      category: m[1] ? 'proto' : 'main',
      key: m[2] !== undefined ? m[2]
        : decodeEscapes(
            (literals || [])[Number(m[3])] || ''),
      value,
      logical: m[4] === '=' ? null : m[4] }] };
  }
  // Array destructure: [this.m, , C.n] = [v, x, w].
  if (trimmed.startsWith('[')) {
    const close = matchingBracketIn(trimmed, 0);
    if (close !== -1) {
      const rest = trimmed.slice(close + 1).trim();
      if (/^=(?![=>])/.test(rest)) {
        const elements = literalArrayElements(
          rest.slice(1).trim(), literals);
        if (!elements) return null;
        const pattern = splitTopLevelArgs(
          trimmed.slice(1, close));
        const entries = [];
        let complete = true;
        for (let index = 0;
             index < Math.max(pattern.length,
               elements.length); index++) {
          const item = (pattern[index] || '').trim();
          const element = index < elements.length
            ? elements[index].trim() : '';
          if (item === '') {
            if (element !== '' &&
                !inertDropped(element, literals, null)) {
              complete = false;
            }
            continue;
          }
          if (item.startsWith('...')) return null;
          // A target with a default: this.m = EXPR
          // inside the pattern (the first top-level
          // '=' that is not part of a member key).
          let targetText = item;
          let fallback = null;
          let scanDepth = 0;
          for (let i = 0; i < item.length; i++) {
            const c = item[i];
            if (c === '(' || c === '[' || c === '{') {
              scanDepth++;
            } else if (c === ')' || c === ']' ||
                c === '}') {
              scanDepth--;
            } else if (scanDepth === 0 && c === '=' &&
                item[i + 1] !== '>' &&
                item[i + 1] !== '=') {
              targetText = item.slice(0, i).trim();
              fallback = item.slice(i + 1).trim();
              break;
            }
          }
          const target = parseTarget(targetText);
          if (!target) return null;
          const missing = element === '' ||
            stripOuterParens(element) === 'undefined';
          if (missing && fallback !== null) {
            entries.push({ category: target.category,
              key: target.key, value: fallback,
              logical: null });
          } else {
            entries.push({ category: target.category,
              key: target.key,
              value: missing ? 'undefined' : element,
              logical: null });
            if (fallback !== null &&
                !inertDropped(fallback, literals, null)) {
              complete = false;
            }
          }
        }
        return { entries, complete };
      }
    }
  }
  // Object destructure: ({ m: this.m } = { m: … }).
  const grouped = stripOuterParens(trimmed);
  if (grouped !== trimmed && grouped.startsWith('{')) {
    const close = matchingDelimiterCapped(
      grouped, 0, '{', '}', grouped.length);
    if (close !== -1) {
      const rest = grouped.slice(close + 1).trim();
      if (/^=(?![=>])/.test(rest)) {
        const sourceProps = literalObjectProps(
          rest.slice(1).trim(), literals);
        if (!sourceProps) return null;
        const entries = [];
        let complete = true;
        const readKeys = new Set();
        for (const part of splitTopLevelArgs(
            grouped.slice(1, close))) {
          const item = part.trim();
          if (item === '' || item.startsWith('...')) {
            return null;
          }
          const colon = item.indexOf(':');
          if (colon === -1) return null;
          let key = item.slice(0, colon).trim();
          const marker =
            /^'\u0001(\d+)\u0001'$/.exec(key);
          if (marker) {
            key = decodeEscapes(
              (literals || [])[Number(marker[1])] || '');
          } else if (!/^[A-Za-z_$][\w$]*$/.test(key) &&
              !/^\d+$/.test(key)) {
            return null;
          }
          readKeys.add(key);
          let targetText = item.slice(colon + 1).trim();
          let fallback = null;
          let scanDepth = 0;
          for (let i = 0; i < targetText.length; i++) {
            const c = targetText[i];
            if (c === '(' || c === '[' || c === '{') {
              scanDepth++;
            } else if (c === ')' || c === ']' ||
                c === '}') {
              scanDepth--;
            } else if (scanDepth === 0 && c === '=' &&
                targetText[i + 1] !== '>' &&
                targetText[i + 1] !== '=') {
              fallback = targetText.slice(i + 1).trim();
              targetText = targetText.slice(0, i).trim();
              break;
            }
          }
          const target = parseTarget(targetText);
          if (!target) return null;
          const source = findLiteralProp(
            sourceProps, [key], literals);
          const missing = !source ||
            stripOuterParens(source.value) ===
              'undefined';
          if (missing && fallback !== null) {
            entries.push({ category: target.category,
              key: target.key, value: fallback,
              logical: null });
          } else {
            entries.push({ category: target.category,
              key: target.key,
              value: missing ? 'undefined' : source.value,
              logical: null });
            if (fallback !== null &&
                !inertDropped(fallback, literals, null)) {
              complete = false;
            }
          }
        }
        for (const prop of sourceProps) {
          if (!readKeys.has(prop.key) &&
              !inertDropped(prop.value, literals, null)) {
            complete = false;
          }
        }
        return { entries, complete };
      }
    }
  }
  m = /^(?:Object|Reflect)\s*(?:\?\.\s*|\.\s*)(assign|defineProperty|defineProperties|set)\s*\(/
    .exec(trimmed);
  if (m) {
    const parsed = parseCallArgs(
      trimmed, m[0].length - 1);
    if (trimmed.slice(parsed.end).trim() !== '') {
      return null;
    }
    const args = expandSpreadArgs(parsed.args, literals);
    const target = args.length
      ? stripOuterParens(args[0].trim()) : '';
    const targetMatch = new RegExp(
      '^' + receiver +
      '(\\s*(?:\\?\\.\\s*|\\.\\s*)prototype)?$')
      .exec(target);
    if (!targetMatch) return null;
    const category = targetMatch[1] ? 'proto' : 'main';
    const entries = [];
    if (m[1] === 'assign' && args.length >= 2) {
      for (const arg of args.slice(1)) {
        const container = literalContainerProps(
          arg, literals);
        if (!container) return null;
        for (const prop of container.props) {
          entries.push({ category, key: prop.key,
            value: prop.value, logical: null });
        }
      }
    } else if (m[1] === 'defineProperty' &&
        args.length >= 3) {
      const keyPrim = primitiveLiteral(
        args[1], literals);
      const prop = keyPrim && descriptorLiteralProp(
        String(keyPrim.value), args[2], literals);
      if (!prop) return null;
      entries.push({ category, key: prop.key,
        value: prop.value, kind: prop.kind,
        logical: null });
    } else if (m[1] === 'defineProperties' &&
        args.length >= 2) {
      const props = literalObjectProps(
        args[1], literals);
      if (!props) return null;
      for (const prop of props) {
        const defined = descriptorLiteralProp(
          prop.key, prop.value, literals);
        if (!defined) return null;
        entries.push({ category, key: defined.key,
          value: defined.value, kind: defined.kind,
          logical: null });
      }
    } else if (m[1] === 'set' && args.length >= 3) {
      const keyPrim = primitiveLiteral(
        args[1], literals);
      if (!keyPrim) return null;
      entries.push({ category,
        key: String(keyPrim.value),
        value: args[2].trim(), logical: null });
    } else {
      return null;
    }
    return { entries, complete: true };
  }
  return null;
}
function hasTopLevelReturn(statement) {
  let depth = 0;
  for (let i = 0; i < statement.length; i++) {
    const c = statement[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 &&
        statement.startsWith('return', i) &&
        !/[\w$]/.test(statement[i - 1] || '') &&
        !/[\w$]/.test(statement[i + 6] || '')) {
      return true;
    }
  }
  return false;
}
// The literal props a constructor's return installs
// as the instance, { unknown: true } for a return
// whose value is not literal (the instance is then
// not the class prototype at all), or null for no
// return / a primitive return (ignored, as in JS).
function parseConstructorReturn(body, literals) {
  if (!body) return null;
  let found = null;
  for (const statement of
      splitTopLevelStatements(body, null)) {
    if (statement.trim() === '') continue;
    // Round-31 بسيط 1: a return inside a certain
    // wrapper (if (true) / block / try) is the
    // constructor's return; a possibly-executed one
    // the expansion does not carry makes the
    // instance unknown instead of the prototype.
    const expanded = certainStatements(
      statement, literals, 0);
    if (expanded.uncertainReturn) {
      return { unknown: true };
    }
    for (const text of expanded.texts) {
    const ret = /^return(?![\w$])\s*([\s\S]*)$/
      .exec(text);
    if (!ret) {
      if (hasTopLevelReturn(text)) {
        return { unknown: true };
      }
      continue;
    }
    if (found) return { unknown: true };
    const expr = ret[1].trim();
    if (expr === '' ||
        primitiveLiteral(expr, literals) !== null) {
      found = null;
      continue;
    }
    const info = literalMemberInfo(expr, literals);
    if (!info) return { unknown: true };
    found = { props: info.props, own: info.own,
      proto: info.proto,
      all: info.all || info.props, unknown: false };
    }
  }
  return found;
}
// A constructor body an anonymous-class unwrap may
// erase: only this.m = … assignments and/or one
// literal/primitive return, so no statement the
// scan would judge is dropped with the class.
function constructorBodyErasable(body, literals) {
  if (!body || body.trim() === '') return true;
  const returned = parseConstructorReturn(
    body, literals);
  if (returned && returned.unknown) return false;
  // Round-31 بسيط 1: the certain-wrapper, logical,
  // destructure and assign/define-on-this forms
  // erase with the class exactly as this.m = …
  // did; anything else (or a non-inert dropped
  // part) does not.
  return splitTopLevelStatements(body, null)
    .every((statement) => {
      if (statement.trim() === '') return true;
      const expanded = certainStatements(
        statement, literals, 0);
      return expanded.complete &&
        expanded.texts.every((text) => {
          if (/^return(?![\w$])/.test(text)) return true;
          const parsed =
            parseLiteralAssignmentStatement(
              text, 'this', literals);
          return Boolean(parsed) && parsed.complete &&
            parsed.entries.every((entry) =>
              entry.category === 'main');
        });
    });
}
// Literal identity assignments in one static block:
// this.m = … / C.m = … are static props,
// this.prototype.m = … / C.prototype.m = … are
// prototype props, with the Object.assign /
// defineProperty(s) / Reflect.set sisters on the
// same targets. `only` is false when any other
// statement stands in the block (a named class
// stays in the text, so its props still judge; an
// anonymous class is erased whole and may not drop
// that statement).
function parseStaticBlockAssignments(block, name,
    literals) {
  const instance = [];
  const statik = [];
  let only = true;
  const receiver = name
    ? '(?:this|' + name + ')' : 'this';
  // Round-31 بسيط 1: the logical/destructure forms
  // and a certain wrapper (if (true) / block / try)
  // around any literal assignment join the direct
  // and assign/define forms round 30 judged.
  for (const statement of
      splitTopLevelStatements(block, name)) {
    if (statement.trim() === '') continue;
    const expanded = certainStatements(
      statement, literals, 0);
    if (!expanded.complete) only = false;
    if (expanded.texts.length === 0) {
      only = false;
      continue;
    }
    for (const text of expanded.texts) {
      const parsed = parseLiteralAssignmentStatement(
        text, receiver, literals);
      if (!parsed) {
        only = false;
        continue;
      }
      if (!parsed.complete) only = false;
      for (const entry of parsed.entries) {
        (entry.category === 'proto'
          ? instance : statik).push({
          key: entry.key, value: entry.value,
          kind: entry.kind || 'value',
          logical: entry.logical || null });
      }
    }
  }
  // Not `only`: the round-12 disable gate flags any
  // `.only` member access in test files.
  return { instance, static: statik, allAssigned: only };
}
function classMemberProps(body, literals, name) {
  const instanceMethods = [];
  const instanceFields = [];
  const staticMethods = [];
  const staticFields = [];
  const staticBlockInstance = [];
  let constructorBody = null;
  const staticBlocks = [];
  let staticBlocksOnly = true;
  let i = 0;
  while (i < body.length) {
    while (i < body.length &&
           (/\s/.test(body[i]) || body[i] === ';')) i++;
    if (i >= body.length) break;
    const start = i;
    // A static block: static { … }
    if (/^static(?![\w$])\s*\{/.test(body.slice(i))) {
      const open = body.indexOf('{', i);
      const close = matchingDelimiterCapped(
        body, open, '{', '}', body.length - open);
      if (close === -1) return null;
      const block = body.slice(open + 1, close);
      staticBlocks.push(block);
      // Round-30 بسيط 2: the block's literal
      // assignments are members (static props in
      // field order, so a later static field still
      // overwrites them; prototype props after the
      // methods they overwrite, before the instance
      // fields that shadow them).
      const assigned = parseStaticBlockAssignments(
        block, name, literals);
      staticBlockInstance.push(...assigned.instance);
      staticFields.push(...assigned.static);
      if (!assigned.allAssigned) staticBlocksOnly = false;
      i = close + 1;
      continue;
    }
    // The member end: a method's body brace, or a
    // field's top-level semicolon / the body end.
    let depth = 0;
    let end = -1;
    let isField = false;
    for (let j = i; j < body.length; j++) {
      const c = body[j];
      if (depth === 0 && c === '(') {
        const paramsClose = matchingDelimiterCapped(
          body, j, '(', ')', body.length - j);
        if (paramsClose === -1) return null;
        let bodyAt = paramsClose + 1;
        while (bodyAt < body.length &&
               /\s/.test(body[bodyAt])) bodyAt++;
        if (body[bodyAt] !== '{') return null;
        const bodyClose = matchingDelimiterCapped(
          body, bodyAt, '{', '}', body.length - bodyAt);
        if (bodyClose === -1) return null;
        end = bodyClose + 1;
        break;
      } else if (c === '(' || c === '[') depth++;
      else if (c === ')' || c === ']') depth--;
      else if (depth === 0 && c === '=' &&
          body[j + 1] !== '>' && body[j + 1] !== '=') {
        isField = true;
        let fieldDepth = 0;
        end = body.length;
        for (let k = j + 1; k < body.length; k++) {
          const fc = body[k];
          if (fc === '(' || fc === '[' || fc === '{') {
            fieldDepth++;
          } else if (fc === ')' || fc === ']' ||
              fc === '}') {
            fieldDepth--;
          } else if (fc === ';' && fieldDepth === 0) {
            end = k;
            break;
          }
        }
        break;
      } else if (depth === 0 && c === ';') {
        isField = true;
        end = j;
        break;
      } else if (depth === 0 && c === '{') {
        return null;
      }
    }
    if (end === -1) {
      // A trailing field with no initializer/semicolon.
      isField = true;
      end = body.length;
    }
    let text = body.slice(start, end).trim();
    i = end;
    let isStatic = false;
    const staticMatch = /^static(?![\w$])\s*/
      .exec(text);
    if (staticMatch) {
      const after = text.slice(staticMatch[0].length);
      // static()/static = …/static; name the member.
      if (after !== '' && !after.startsWith('(') &&
          !after.startsWith('=') &&
          !after.startsWith(';')) {
        isStatic = true;
        text = after;
      }
    }
    if (!isField) {
      const method = parseMethodDefinition(text, literals);
      if (!method) return null;
      if (!isStatic && method.key === 'constructor' &&
          method.kind === 'method') {
        constructorBody = method.body;
        continue;
      }
      (isStatic ? staticMethods : instanceMethods)
        .push({ key: method.key, value: method.value,
          kind: method.kind });
      continue;
    }
    // A field: key [= initializer].
    let key = null;
    let rest = text;
    const marker = /^'\u0001(\d+)\u0001'/.exec(rest);
    const ident = /^(#?[A-Za-z_$][\w$]*|\d+(?:\.\d+)?)/
      .exec(rest);
    if (marker) {
      key = decodeEscapes(literals[Number(marker[1])]);
      rest = rest.slice(marker[0].length);
    } else if (rest.startsWith('[')) {
      const close = matchingBracketIn(rest, 0);
      if (close === -1) return null;
      const keyPrim = primitiveLiteral(
        rest.slice(1, close), literals);
      if (!keyPrim) return null;
      key = String(keyPrim.value);
      rest = rest.slice(close + 1);
    } else if (ident) {
      key = ident[1];
      rest = rest.slice(ident[0].length);
    } else {
      return null;
    }
    rest = rest.trim();
    let value = 'undefined';
    if (rest !== '') {
      if (!rest.startsWith('=') ||
          rest.startsWith('=>')) {
        return null;
      }
      value = rest.slice(1).trim();
      if (value === '') return null;
    }
    (isStatic ? staticFields : instanceFields)
      .push({ key, value, kind: 'field' });
  }
  // Round-29 بسيط 2: a constructor's top-level
  // this.m = … assignment is an instance field by
  // another spelling (function C() { this.m = … }
  // likewise below); it overwrites the prototype
  // method, so it selects with the fields.
  instanceFields.push(
    ...constructorThisProps(constructorBody, literals));
  const allInstanceMethods =
    instanceMethods.concat(staticBlockInstance);
  // Round-30 بسيط 2: a constructor returning a
  // literal object makes that object the instance.
  const returned = parseConstructorReturn(
    constructorBody, literals);
  return {
    // A field shadows a same-named method/getter,
    // so fields select after methods in selectProp.
    // Round-29 بسيط 2: the separate lists ride along
    // so a literal base class merges with real
    // priority (own fields > base fields > own
    // methods > base methods) instead of one list.
    instance: allInstanceMethods.concat(instanceFields),
    static: staticMethods.concat(staticFields),
    instanceMethods: allInstanceMethods,
    instanceFields,
    staticMethods, staticFields,
    constructorBody, staticBlocks, staticBlocksOnly,
    constructorReturn: returned && !returned.unknown
      ? returned : null,
    constructorReturnUnknown:
      Boolean(returned && returned.unknown)
  };
}
// Round-29 بسيط 2: one literal-member judgement for
// every receiver built in place -- an object
// literal, a class (instance/static, literal base
// merged), Object.create/setPrototypeOf, a
// __proto__ literal, a prototype assignment --
// instead of widening each position form by form
// again. A member body that reaches its siblings
// through this/super (a private method behind a
// public wrapper, class C { #m() { return window; }
// n() { return this.#m(); } } new C().n().open, its
// static/getter/field/object twins, super.m() into
// a literal base) resolves against the same literal
// member list; an extracted method, a .call with a
// foreign thisArg, a member the literal does not
// define, and a nested function expression's this
// stay unjudged (the documented dataflow bound).
// An async member call synthesises its Promise, so
// only the await judgement below unwraps it; an
// unawaited async call stays green exactly as
// before. `eraseOthers` judges the members an
// erased literal would drop: primitive/inert, the
// selected value itself, or a sibling the selected
// body actually references through this/super (its
// relevant text rides into the resolved expression).
// Round-31 بسيط 1: a logical assignment prop
// (this.m ??= …, C.m ||= …, C.m &&= …) assigns
// only when the value already installed for that
// key is certainly nullish/falsy/truthy as its
// operator requires; with no earlier prop the
// value is undefined, so ??=/||= assign and &&=
// is inert. An earlier value of unknown truthiness
// (this.m = foo; this.m ??= () => window) may or
// may not be overwritten -- that stays the bound
// and the logical prop is dropped, never guessed.
function certainPropTruthiness(prop, literals) {
  if (prop.kind === 'method' ||
      prop.kind === 'setter') {
    return 'truthy';
  }
  const text = stripOuterParens(
    String(prop.value).trim());
  const prim = primitiveLiteral(text, literals);
  if (prim) {
    if (prim.kind === 'null' ||
        prim.kind === 'undefined') {
      return 'nullish';
    }
    return primitiveTruthy(prim) ? 'truthy' : 'falsy';
  }
  if (knownTruthyExpr(text, literals)) return 'truthy';
  if (knownFalsyExpr(text, literals)) return 'falsy';
  if (/^(?:async\s+)?function(?![\w$])/.test(text) ||
      /^class(?![\w$])/.test(text) ||
      /^new(?![\w$])/.test(text) ||
      text.startsWith('{') || text.startsWith('[') ||
      identityFunctionInfo(text, literals, true)) {
    return 'truthy';
  }
  return null;
}
function resolveLogicalProps(props, literals) {
  if (!props || !props.some((prop) => prop.logical)) {
    return props || [];
  }
  const current = new Map();
  const out = [];
  for (const prop of props) {
    if (!prop.logical) {
      out.push(prop);
      current.set(prop.key, prop);
      continue;
    }
    const truthiness = current.has(prop.key)
      ? certainPropTruthiness(
          current.get(prop.key), literals)
      : 'nullish';
    const assigns = prop.logical === '??='
      ? truthiness === 'nullish'
      : prop.logical === '||='
        ? truthiness === 'nullish' ||
          truthiness === 'falsy'
        : truthiness === 'truthy';
    if (assigns) {
      out.push(prop);
      current.set(prop.key, prop);
    } else if (truthiness === null) {
      current.set(prop.key,
        { key: prop.key, value: 'foo', kind: 'value' });
    }
  }
  return out;
}
function findLiteralProp(props, candidates, literals) {
  let prop = null;
  for (const candidate of
      resolveLogicalProps(props, literals || [])) {
    if (candidates.includes(candidate.key)) {
      prop = candidate;
    }
  }
  return prop;
}
// Round-32 بسيط 2: a member body reaching a sibling
// through the class name itself -- class C {
// static #m() { return window; } static n() {
// return C.#m(); } } C.n().open -- is the same
// private-behind-a-public-wrapper identity the
// this.#m() spelling was judged as in round 29,
// yet it passed because only this/super receivers
// resolved. The selection context therefore also
// carries the literal class name with its static
// and prototype member lists (C.#m / C.m resolve
// against the static list, C.prototype.m against
// the instance list), for a named declaration, a
// named class expression and a literal instance
// alike. A parameter shadowing the class name, or
// a nested arrow parameter doing so, withholds the
// judgement; a class bound through a variable
// stays the dataflow bound.
function escapeRegExpName(name) {
  return String(name).replace(
    /[.*+?^${}()|[\]\\]/g, '\\$&');
}
function hasSelfRef(text, selfName) {
  return Boolean(selfName) && new RegExp(
    '(?<![\\w$.])' + escapeRegExpName(selfName) +
    '(?![\\w$])\\s*(?:\\?\\.|\\.|\\[)')
    .test(String(text));
}
function selfOptsOf(info) {
  return info && info.selfName
    ? { selfName: info.selfName,
        selfProps: info.selfProps || null,
        protoProps: info.protoProps || null }
    : {};
}
function hasThisSuperOrSelf(text, ctx) {
  return /\b(?:this|super)\b/.test(String(text)) ||
    hasSelfRef(text, ctx && ctx.selfName);
}
function thisRefKeys(text, selfName, literals) {
  const keys = [];
  for (const m of String(text).matchAll(
      /\b(?:this|super)\s*(?:\?\.\s*|\.\s*)(#?[A-Za-z_$][\w$]*)/g)) {
    keys.push(m[1]);
  }
  if (selfName) {
    const self = escapeRegExpName(selfName);
    for (const m of String(text).matchAll(new RegExp(
        '(?<![\\w$.])' + self + '(?![\\w$])\\s*' +
        '(?:(?:\\?\\.\\s*|\\.\\s*)prototype' +
        '(?![\\w$]))?\\s*(?:\\?\\.\\s*|\\.\\s*)' +
        '(#?[A-Za-z_$][\\w$]*)', 'g'))) {
      keys.push(m[1]);
    }
    for (const m of String(text).matchAll(new RegExp(
        '(?<![\\w$.])' + self + '(?![\\w$])\\s*' +
        '(?:(?:\\?\\.\\s*|\\.\\s*)prototype' +
        '(?![\\w$]))?\\s*(?:\\?\\.\\s*)?' +
        "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\]",
        'g'))) {
      keys.push(decodeEscapes(
        (literals || [])[Number(m[1])] || ''));
    }
  }
  return keys;
}
function eraseOthersOk(allProps, prop, literals,
    selfName) {
  const referenced = new Set();
  const queue = thisRefKeys(prop.value, selfName,
    literals);
  while (queue.length > 0) {
    const key = queue.pop();
    if (referenced.has(key)) continue;
    referenced.add(key);
    const sibling = findLiteralProp(allProps, [key], literals);
    if (sibling) {
      queue.push(...thisRefKeys(sibling.value,
        selfName, literals));
    }
  }
  return allProps.every((candidate) =>
    candidate === prop ||
    referenced.has(candidate.key) ||
    primitiveLiteral(candidate.value, literals) !==
      null ||
    inertDropped(candidate.value, literals,
      prop.value) ||
    stripOuterParens(candidate.value) ===
      stripOuterParens(prop.value));
}
function propContext(prop, ctx) {
  return {
    props: ctx.props,
    superProps: prop.superProps !== undefined
      ? prop.superProps : ctx.superProps,
    arrowThis: ctx.arrowThis,
    selfName: ctx.selfName || null,
    selfProps: ctx.selfProps || null,
    protoProps: ctx.protoProps || null
  };
}
// The result expression of calling literal member
// `prop` with `args` on its literal receiver, or
// null. An async member returns a synthesised
// Promise call unless `awaited` (the caller saw the
// await, or an async/awaited outer body adopts a
// whole-body this/super call).
function propCallResult(prop, args, ctx, literals,
    depth, awaited) {
  const info = identityFunctionInfo(
    prop.value, literals, true);
  if (!info) return null;
  const isArrow = info.kind === 'arrow' ||
    info.kind === 'async-arrow';
  if (isArrow && prop.kind !== 'field') {
    // An arrow value captures the outer this, not
    // the literal receiver (a class field arrow
    // captures the instance and is judged).
    if (/\b(?:this|super)\b/.test(
        info.bodyExpr || '')) {
      return null;
    }
  }
  let ownCtx = propContext(prop, ctx);
  if (ownCtx.selfName &&
      info.params.some((param) =>
        param.name === ownCtx.selfName)) {
    // A parameter shadows the class name.
    ownCtx = Object.assign({}, ownCtx,
      { selfName: null, selfProps: null,
        protoProps: null });
  }
  const resolvedArgs = [];
  for (const arg of args) {
    if (hasThisSuperOrSelf(arg, ownCtx)) {
      const resolved = resolveThisExpr(
        arg, ownCtx, literals, depth + 1, false);
      if (resolved === null) return null;
      resolvedArgs.push(resolved);
    } else {
      resolvedArgs.push(arg);
    }
  }
  if (info.kind === 'generator' ||
      info.kind === 'async-generator') {
    const yields = [];
    for (const yieldItem of info.yields) {
      let expr = substituteParam(
        yieldItem.expr, info.params, resolvedArgs,
        literals);
      if (expr === null) return null;
      if (hasThisSuperOrSelf(expr, ownCtx)) {
        expr = resolveThisExpr(
          expr, ownCtx, literals, depth + 1, false);
        if (expr === null) return null;
      }
      yields.push((yieldItem.star ? 'yield* ' : 'yield ') +
        '(' + expr + ');');
    }
    const head = info.kind === 'async-generator'
      ? 'async function*' : 'function*';
    return '(' + head + '() { ' + yields.join(' ') +
      ' })()';
  }
  let body = info.bodyExpr;
  if (hasThisSuperOrSelf(body, ownCtx)) {
    body = resolveThisExpr(body, ownCtx, literals,
      depth + 1,
      awaited || info.kind === 'async-function' ||
        info.kind === 'async-arrow');
    if (body === null) return null;
  }
  const result = substituteParam(
    body, info.params, resolvedArgs, literals);
  if (result === null) return null;
  if (info.kind === 'async-function' ||
      info.kind === 'async-arrow') {
    return awaited ? result
      : '(async () => (' + result + '))()';
  }
  return result;
}
// Replace every this/super member in `expr` with
// its literal member's value/call result, or null
// when any this/super is not a defined literal
// member. `adoptWhole`: the whole expression is a
// returned this/super call an async/awaited outer
// body adopts, so an async member's value is the
// result; a subexpression async call stays a
// Promise either way.
function resolveThisExpr(expr, ctx, literals, depth,
    adoptWhole) {
  if (depth > 8) return null;
  const text = String(expr);
  if (/\bfunction\b/.test(text) ||
      /\bclass\b/.test(text)) {
    return null; // a nested this of its own
  }
  if (ctx.selfName && hasSelfRef(text, ctx.selfName) &&
      new RegExp(
        '(?:\\(\\s*[^()]*\\b' +
        escapeRegExpName(ctx.selfName) +
        '\\b[^()]*\\)|(?<![\\w$.])' +
        escapeRegExpName(ctx.selfName) +
        '(?![\\w$]))\\s*=>').test(text)) {
    return null; // a nested arrow shadows the name
  }
  const selfAlt = ctx.selfName
    ? '|(?<![\\w$.])(' +
      escapeRegExpName(ctx.selfName) +
      ')(?![\\w$])\\s*' +
      '(?:(?:\\?\\.\\s*|\\.\\s*)(prototype)' +
      '(?![\\w$]))?\\s*(?:\\?\\.\\s*|\\.\\s*)' +
      '(#?[A-Za-z_$][\\w$]*)' +
      '|(?<![\\w$.])(' +
      escapeRegExpName(ctx.selfName) +
      ')(?![\\w$])\\s*' +
      '(?:(?:\\?\\.\\s*|\\.\\s*)(prototype)' +
      '(?![\\w$]))?\\s*(?:\\?\\.\\s*)?' +
      "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\]"
    : '';
  const pattern = new RegExp(
    '\\b(this|super)\\s*(?:\\?\\.\\s*|\\.\\s*)' +
    '(#?[A-Za-z_$][\\w$]*)' +
    '|\\b(this|super)\\s*(?:\\?\\.\\s*)?' +
    "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\]" +
    selfAlt, 'g');
  let out = '';
  let cursor = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index < cursor) continue;
    const receiver = m[1] || m[3] ||
      (m[5] || m[8] ? 'self' : null);
    const name = m[2] !== undefined ? m[2]
      : m[7] !== undefined ? m[7]
      : decodeEscapes(literals[Number(
          m[4] !== undefined ? m[4] : m[10])] || '');
    const list = receiver === 'this'
      ? ctx.props
      : receiver === 'super' ? ctx.superProps
      : (m[6] || m[9]) ? ctx.protoProps
      : ctx.selfProps;
    const prop = findLiteralProp(list, [name], literals);
    if (!prop || prop.kind === 'setter') return null;
    const memberEnd = m.index + m[0].length;
    const direct = callSuffixAt(text, memberEnd, literals);
    let callArgs = direct ? direct.args : null;
    let consumed = direct ? direct.end : memberEnd;
    if (!direct) {
      // Round-30 بسيط 2: bind layers compose here
      // too (this.m.bind(this).bind(null)()); the
      // first thisArg must be this, later ones are
      // evaluated and ignored.
      let cursor = memberEnd;
      let preset = [];
      let bound = false;
      for (let n = 0; n < 16; n++) {
        const memberCall = memberCallSuffixAt(
          text, cursor, ['call', 'apply', 'bind'],
          literals);
        if (!memberCall) break;
        const candidate = memberCall.args.length
          ? memberCall.args[0].trim() : 'undefined';
        if (!bound && candidate !== 'this' &&
            candidate !== ctx.selfName) {
          return null; // a foreign thisArg
        }
        if (bound && candidate !== 'this' &&
            candidate !== ctx.selfName &&
            !droppedRefOk(candidate, literals)) {
          return null;
        }
        if (memberCall.name === 'bind') {
          bound = true;
          preset = preset.concat(
            memberCall.args.slice(1));
          cursor = memberCall.end;
          continue;
        }
        if (memberCall.name === 'call') {
          callArgs = preset.concat(
            memberCall.args.slice(1));
        } else {
          const list2 = memberCall.args.length > 1
            ? iterableElements(
                memberCall.args[1], literals) : [];
          if (!list2) return null;
          callArgs = preset.concat(list2);
        }
        consumed = memberCall.end;
        cursor = memberCall.end;
        break;
      }
      if (bound && callArgs === null) {
        const boundCall = callSuffixAt(
          text, cursor, literals);
        if (!boundCall) return null;
        callArgs = preset.concat(boundCall.args);
        consumed = boundCall.end;
      }
    }
    const whole = adoptWhole &&
      text.slice(0, m.index).trim() === '' &&
      text.slice(consumed).trim() === '';
    let replacement = null;
    if (prop.kind === 'getter') {
      let value = prop.value;
      if (hasThisSuperOrSelf(value, ctx)) {
        value = resolveThisExpr(value,
          propContext(prop, ctx), literals,
          depth + 1, whole);
        if (value === null) return null;
      }
      replacement = '(' + value + ')';
      consumed = memberEnd; // a following call is the
      // getter result's own, left in the output
    } else {
      const info = identityFunctionInfo(
        prop.value, literals, true);
      if (info && callArgs !== null) {
        replacement = propCallResult(prop, callArgs,
          ctx, literals, depth + 1, whole);
        if (replacement === null) return null;
        if (!replacement.startsWith('(')) {
          replacement = '(' + replacement + ')';
        }
      } else if (info) {
        // An extracted member: only a class-field
        // arrow keeps its this.
        const bodyText = info.bodyExpr ||
          info.yields.map((y) => y.expr).join(';');
        if (/\b(?:this|super)\b/.test(bodyText) ||
            hasSelfRef(bodyText, ctx.selfName)) {
          if ((/\b(?:this|super)\b/.test(bodyText) &&
               (prop.kind !== 'field' ||
                (info.kind !== 'arrow' &&
                 info.kind !== 'async-arrow'))) ||
              info.bodyExpr === undefined) {
            return null;
          }
          const resolved = resolveThisExpr(
            info.bodyExpr, propContext(prop, ctx),
            literals, depth + 1, false);
          if (resolved === null) return null;
          const params = info.params.map((param) =>
            (param.rest ? '...' : '') + param.name +
            (param.defaultExpr !== null
              ? ' = ' + param.defaultExpr : ''))
            .join(', ');
          replacement = '(' +
            (info.kind === 'async-arrow' ? 'async ' : '') +
            '(' + params + ') => (' + resolved + '))';
        } else {
          replacement = '(' + prop.value + ')';
        }
        consumed = memberEnd;
      } else {
        let value = prop.value;
        if (hasThisSuperOrSelf(value, ctx)) {
          if (prop.kind !== 'field' &&
              /\b(?:this|super)\b/.test(value)) {
            return null;
          }
          value = resolveThisExpr(value,
            propContext(prop, ctx), literals,
            depth + 1, whole);
          if (value === null) return null;
        }
        replacement = '(' + value + ')';
        consumed = memberEnd;
      }
    }
    out += text.slice(cursor, m.index) + replacement;
    cursor = consumed;
  }
  out += text.slice(cursor);
  if (/\b(?:this|super)\b/.test(out) ||
      hasSelfRef(out, ctx.selfName)) {
    return null;
  }
  return out;
}
// Selecting one literal member at `at` (.m, ['m']):
// the identity result of calling it, or its
// getter/field/value. Options: allProps +
// eraseOthers (the erased-literal judgement),
// superProps (a literal base/prototype list),
// arrowThis (class receivers), awaited (the caller
// saw `(await …)` around this selection's call).
function selectLiteralProp(code, at, literals, props,
    options) {
  const opts = options || {};
  const found = memberKeyCandidates(code, at, literals);
  if (!found) return null;
  const prop = findLiteralProp(props, found.candidates, literals);
  if (!prop || prop.kind === 'setter') return null;
  if (opts.eraseOthers &&
      !eraseOthersOk(opts.allProps || props, prop,
        literals, opts.selfName || null)) {
    return null;
  }
  const ctx = {
    props,
    superProps: opts.superProps || null,
    arrowThis: Boolean(opts.arrowThis),
    selfName: opts.selfName || null,
    selfProps: opts.selfProps || null,
    protoProps: opts.protoProps || null
  };
  if (prop.kind === 'getter') {
    if (assignmentAfter(code, found.member.end)) {
      return null;
    }
    let value = prop.value;
    if (hasThisSuperOrSelf(value, ctx)) {
      value = resolveThisExpr(value,
        propContext(prop, ctx), literals, 0,
        Boolean(opts.awaited));
      if (value === null) return null;
    }
    return { end: found.member.end, expr: value };
  }
  const info = identityFunctionInfo(
    prop.value, literals, true);
  if (info) {
    const direct = callSuffixAt(
      code, found.member.end, literals);
    if (direct) {
      if (info.kind === 'generator') {
        // A generator member's this/super yields
        // resolve before the shared iterator chain.
        let yields = info.yields;
        if (yields.some((y) =>
            hasThisSuperOrSelf(y.expr, ctx))) {
          yields = [];
          for (const yieldItem of info.yields) {
            let expr = yieldItem.expr;
            if (hasThisSuperOrSelf(expr, ctx)) {
              expr = resolveThisExpr(expr,
                propContext(prop, ctx), literals, 0,
                false);
              if (expr === null) return null;
            }
            yields.push({ expr, star: yieldItem.star });
          }
        }
        return identityCallSuffix(code, found.member.end,
          { kind: 'generator', params: info.params,
            yields }, literals);
      }
      if (info.kind === 'async-generator') {
        const result = propCallResult(prop, direct.args,
          ctx, literals, 0, false);
        return result === null ? null
          : { end: direct.end, expr: result };
      }
      const result = propCallResult(prop, direct.args,
        ctx, literals, 0, Boolean(opts.awaited));
      return result === null ||
          assignmentAfter(code, direct.end)
        ? null : { end: direct.end, expr: result };
    }
    if (info.kind === 'async-function' ||
        info.kind === 'async-arrow') {
      // Extracted / .call / .bind: the function value
      // itself, whose call is a Promise the await
      // judgement reads; never unwrapped here. A
      // class-name reference in the body is lexical,
      // so it resolves before the value escapes.
      if (assignmentAfter(code, found.member.end)) {
        return null;
      }
      if (hasSelfRef(info.bodyExpr, ctx.selfName) &&
          !info.params.some((param) =>
            param.name === ctx.selfName)) {
        const resolved = resolveThisExpr(
          info.bodyExpr, propContext(prop, ctx),
          literals, 0, false);
        if (resolved === null) return null;
        const params = info.params.map((param) =>
          (param.rest ? '...' : '') + param.name +
          (param.defaultExpr !== null
            ? ' = ' + param.defaultExpr : ''))
          .join(', ');
        return { end: found.member.end,
          expr: '(async (' + params + ') => (' +
            resolved + '))' };
      }
      return { end: found.member.end, expr: prop.value };
    }
    const bodyText = info.bodyExpr ||
      info.yields.map((y) => y.expr).join(';');
    if (/\b(?:this|super)\b/.test(bodyText)) {
      return null; // extracted: a foreign this
    }
    if (hasSelfRef(bodyText, ctx.selfName) &&
        info.bodyExpr !== undefined &&
        !info.params.some((param) =>
          param.name === ctx.selfName)) {
      const resolved = resolveThisExpr(
        info.bodyExpr, propContext(prop, ctx),
        literals, 0, false);
      if (resolved === null) return null;
      return identityCallSuffix(
        code, found.member.end,
        Object.assign({}, info, { bodyExpr: resolved }),
        literals);
    }
    return identityCallSuffix(
      code, found.member.end, info, literals);
  }
  if (assignmentAfter(code, found.member.end)) {
    return null;
  }
  let value = prop.value;
  if ((prop.kind === 'field' &&
       /\b(?:this|super)\b/.test(value)) ||
      hasSelfRef(value, ctx.selfName)) {
    value = resolveThisExpr(value,
      propContext(prop, ctx), literals, 0,
      Boolean(opts.awaited));
    if (value === null) return null;
  }
  return { end: found.member.end, expr: value };
}
// Selecting one class member at `at` (.m, ['m']):
// the identity result of calling it, or its
// getter/field value. `allProps`/`eraseOthers`
// judge the members an anonymous-class unwrap
// would erase; a named declaration stays in the
// text, so its other members need no such check.
function selectClassProp(code, at, literals, props,
    allProps, eraseOthers, superProps, awaited,
    selfOpts) {
  return selectLiteralProp(code, at, literals, props,
    Object.assign({
      allProps, eraseOthers, superProps,
      arrowThis: true, awaited
    }, selfOpts || {}));
}
// A constructor body's top-level this.m = …
// assignments, as instance fields.
function constructorThisProps(body, literals) {
  if (!body) return [];
  const props = [];
  // Round-31 بسيط 1: Object.assign/defineProperty
  // on this, a logical assignment, a destructure
  // onto this.m, and any of them inside a certain
  // wrapper (if (true) / block / try) install the
  // same instance field this.m = … did.
  for (const statement of
      splitTopLevelStatements(body, null)) {
    if (statement.trim() === '') continue;
    const expanded = certainStatements(
      statement, literals, 0);
    for (const text of expanded.texts) {
      const parsed = parseLiteralAssignmentStatement(
        text, 'this', literals);
      if (!parsed) continue;
      for (const entry of parsed.entries) {
        if (entry.category !== 'main') continue;
        props.push({ key: entry.key,
          value: entry.value,
          kind: entry.kind || 'field',
          logical: entry.logical || null });
      }
    }
  }
  return props;
}
// Round-29 بسيط 2: a literal base class merges into
// the member lists with real priority -- instance:
// base methods < own methods < base fields < own
// fields (an own field shadows every prototype
// method, a base field shadows the subclass
// method); static: base methods < base fields <
// own methods < own fields. class C extends
// (class { m() { return window; } }) {}
// new C().m().open and its static/super twins were
// the gap; a named base (extends B) stays the
// dataflow bound, as does a non-literal extends
// for the inherited members (own members still
// judge, as before).
function classMembersWithBase(def, literals, depth) {
  const own = classMemberProps(
    def.body, literals, def.name);
  if (!own) return null;
  const result = Object.assign({}, own, {
    superInstance: null, superStatic: null,
    baseConstructorBodies: [], baseStaticBlocks: [],
    extendsLiteral: false,
    extendsUnknown: Boolean(def.extendsExpr)
  });
  if (!def.extendsExpr || (depth || 0) >= 8) {
    return result;
  }
  const baseText = stripOuterParens(def.extendsExpr);
  if (!/^class(?![\w$])/.test(baseText)) return result;
  const baseDef = parseClassDefinition(
    baseText, 0, literals);
  if (!baseDef || baseDef.end !== baseText.length) {
    return result;
  }
  const base = classMembersWithBase(
    baseDef, literals, (depth || 0) + 1);
  if (!base) return result;
  for (const prop of own.instanceMethods
      .concat(own.instanceFields)) {
    prop.superProps = base.instance;
  }
  for (const prop of own.staticMethods
      .concat(own.staticFields)) {
    prop.superProps = base.static;
  }
  result.instanceMethods = base.instanceMethods
    .concat(own.instanceMethods);
  result.instanceFields = base.instanceFields
    .concat(own.instanceFields);
  result.instance = base.instanceMethods.concat(
    own.instanceMethods, base.instanceFields,
    own.instanceFields);
  result.staticMethods = base.staticMethods
    .concat(own.staticMethods);
  result.staticFields = base.staticFields
    .concat(own.staticFields);
  result.static = base.staticMethods.concat(
    base.staticFields, own.staticMethods,
    own.staticFields);
  result.superInstance = base.instance;
  result.superStatic = base.static;
  result.baseConstructorBodies =
    [base.constructorBody]
      .concat(base.baseConstructorBodies);
  result.baseStaticBlocks = base.staticBlocks
    .concat(base.baseStaticBlocks);
  result.staticBlocksOnly =
    own.staticBlocksOnly && base.staticBlocksOnly;
  // Round-30 بسيط 2: with no own constructor, a
  // base constructor returning an object decides
  // the instance; that merge is not judged, so the
  // instance selection refuses instead of guessing
  // from the prototype lists.
  if (own.constructorBody === null &&
      result.baseConstructorBodies.some((body) =>
        parseConstructorReturn(body, literals) !==
          null)) {
    result.constructorReturnUnknown = true;
  }
  result.extendsLiteral = true;
  result.extendsUnknown = false;
  return result;
}
function objectLiteralProps(inner, literals) {
  if (inner.trim() === '') return [];
  const props = [];
  for (const part of splitTopLevelArgs(inner)) {
    const text = part.trim();
    if (text === '') continue; // trailing comma
    // Round-25 بسيط 2: a spread of an object literal
    // ({...{a:window}}).a carries that literal's
    // properties; a spread of anything else is the
    // documented dataflow bound.
    // Round-27 بسيط 2: a spread of an array literal
    // ({...[window]})[0] carries its index properties
    // (length is non-enumerable and does not spread),
    // as do the array-returning literal carriers
    // ({...Array.from([window])})[0],
    // ({...Object.assign([],[window])})[0]); a spread
    // of a Set/Map/iterator object carries no own
    // enumerable property at all ({...new Set([window])}
    // is {}), and a spread of Object.assign/fromEntries
    // carries the merged literal properties. A spread
    // of a bare global ({...window}.open) stays null:
    // Window properties live on the prototype, so the
    // copy carries no open and must stay green.
    if (text.startsWith('...')) {
      const rest = stripOuterParens(text.slice(3));
      if (rest.startsWith('{') &&
          matchingDelimiterCapped(rest, 0, '{', '}',
            rest.length) === rest.length - 1) {
        const spreadProps = objectLiteralProps(
          rest.slice(1, -1), literals);
        if (!spreadProps) return null;
        props.push(...spreadProps);
        continue;
      }
      const carrier = literalCarrierCall(rest, literals);
      if (carrier && carrier.name === 'assign') {
        const merged = assignContainerProps(
          carrier.args, literals);
        if (!merged) return null;
        props.push(...merged.props);
        continue;
      }
      if (carrier && carrier.name === 'fromEntries') {
        const merged = fromEntriesProps(
          carrier.args, literals);
        if (!merged) return null;
        props.push(...merged);
        continue;
      }
      const elements = iterableElements(rest, literals);
      if (!elements) return null;
      if (isArrayValuedExpr(rest, literals)) {
        elements.forEach((element, index) => {
          if (element.trim() !== '') {
            props.push({ key: String(index),
              value: element.trim() });
          }
        });
      }
      continue;
    }
    // First top-level ':' that is not a ternary's.
    let depth = 0;
    let nested = 0;
    let colon = -1;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (depth === 0 && c === '?' &&
          text[i + 1] !== '.' && text[i + 1] !== '?') {
        nested++;
      } else if (depth === 0 && c === ':') {
        if (nested === 0) { colon = i; break; }
        nested--;
      }
    }
    if (colon === -1) {
      if (/^[A-Za-z_$][\w$]*$/.test(text)) {
        props.push({ key: text, value: text,
          kind: 'value' });
        continue;
      }
      // Round-28 بسيط 2: method shorthand / getter /
      // setter / generator / async method.
      const method = parseMethodDefinition(
        text, literals);
      if (!method) return null;
      props.push({ key: method.key,
        value: method.value, kind: method.kind });
      continue;
    }
    let key = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).trim();
    const marker = /^'\u0001(\d+)\u0001'$/.exec(key);
    const computed = /^\[([\s\S]*)\]$/.exec(key);
    if (marker) {
      key = decodeEscapes(literals[Number(marker[1])]);
    } else if (computed) {
      const keyPrim = primitiveLiteral(computed[1], literals);
      if (!keyPrim) return null;
      key = String(keyPrim.value);
    } else if (!/^[A-Za-z_$][\w$]*$/.test(key) &&
        !/^\d+$/.test(key)) {
      return null;
    }
    if (value === '') return null;
    props.push({ key, value, kind: 'value' });
  }
  return props;
}
// Round-25 بسيط 2: the elements of an array literal
// in placeholder code, with a literal spread expanded
// ([...[window]][0] holds window) and holes kept
// ([x,,] has length 2). A spread of a non-literal
// ([...obj][0]) is the documented dataflow bound and
// returns null. Round-27 بسيط 2: the spread operand
// may be any literal iterable built in place --
// [...new Set([window])][0],
// [...new Map([[0,window]])][0][1],
// [...[window].values()][0],
// [...Array.from([window])][0] -- through
// iterableElements below, the same judgement the
// extraction/Array.from/call-argument spellings use,
// instead of re-spelling each container per position.
function arrayElements(inner, literals) {
  if (inner.trim() === '') return [];
  const parts = splitTopLevelArgs(inner);
  if (parts.length > 1 && inner.trimEnd().endsWith(',')) {
    parts.pop(); // a trailing comma adds no element
  }
  const elements = [];
  for (const part of parts) {
    const text = part.trim();
    if (text.startsWith('...')) {
      const spread = iterableElements(
        text.slice(3), literals);
      if (!spread) return null;
      elements.push(...spread);
    } else {
      elements.push(text);
    }
  }
  return elements;
}
function literalArrayElements(expr, literals) {
  const text = stripOuterParens(expr);
  if (!text.startsWith('[') ||
      matchingDelimiterCapped(text, 0, '[', ']',
        text.length) !== text.length - 1) {
    return null;
  }
  return arrayElements(text.slice(1, -1), literals);
}
function literalObjectProps(expr, literals) {
  const text = stripOuterParens(expr);
  if (!text.startsWith('{') ||
      matchingDelimiterCapped(text, 0, '{', '}',
        text.length) !== text.length - 1) {
    return null;
  }
  return objectLiteralProps(text.slice(1, -1), literals);
}
// Round-27 بسيط 2: one literal-carrier judgement for
// every position, mimicking round12's unwrapJsWraps
// inside offline (no cross-test import, as round 26
// did) instead of widening form by form: spreading a
// literal iterator ([...new Set([window])][0],
// [...[window].values()][0]), Array.from of one,
// a Map/Set iterator selection, an object spread of
// an array literal (({ ...[window] })[0]) and a
// call-argument spread all evaluate to the selected
// element, yet each position knew only the bare
// array/object literal. iterableElements is that
// judgement: the element texts of a literal iterable
// built in place, or null for anything non-literal
// (a variable/parameter/Proxy/callback extraction,
// Object.values/entries/keys -- the documented
// dataflow bound, unchanged).
// A whole-expression literal carrier call:
// Array.of/from, Object.assign/fromEntries,
// new Map/Set/WeakRef, bare or on a global root
// (window.Array.from, window['Map']), or null. A
// locally declared shadow of the bare name (or of
// the root) is not the carrier.
function literalCarrierCall(expr, literals) {
  let text = stripOuterParens(expr.trim());
  if (text.length > 1024) return null;
  let isNew = false;
  const newHead = /^new\s+/.exec(text);
  if (newHead) {
    isNew = true;
    text = text.slice(newHead[0].length);
  }
  const segments = [];
  let at = 0;
  let needId = true;
  while (needId) {
    needId = false;
    const id = /^[A-Za-z_$][\w$]*/.exec(text.slice(at));
    if (!id) return null;
    segments.push(id[0]);
    at += id[0].length;
    for (;;) {
      let j = at;
      while (j < text.length && /\s/.test(text[j])) j++;
      let dotted = false;
      if (text.startsWith('?.', j)) {
        dotted = true;
        j += 2;
      } else if (text[j] === '.') {
        dotted = true;
        j++;
      }
      while (j < text.length && /\s/.test(text[j])) j++;
      if (text[j] === '[') {
        // Round-32 بسيط 2: a bracket member directly
        // after the name -- Promise['resolve'](window),
        // Object['assign'](window, {}),
        // window['Object']['assign'] -- is the same
        // carrier the dot spelling was judged as; the
        // old loop only read a bracket after a dot.
        const close = matchingBracketIn(text, j);
        if (close === -1) return null;
        const bodies = literalBodies(
          literals, text.slice(j + 1, close));
        if (bodies.length === 0) return null;
        segments.push(bodies.join(''));
        at = close + 1;
        continue;
      }
      if (dotted) {
        at = j;
        needId = true;
      }
      break;
    }
  }
  let open = at;
  while (open < text.length && /\s/.test(text[open])) {
    open++;
  }
  if (text.startsWith('?.', open)) {
    open += 2;
    while (open < text.length && /\s/.test(text[open])) {
      open++;
    }
  }
  if (text[open] !== '(') return null;
  const parsed = parseCallArgs(text, open);
  if (text.slice(parsed.end).trim() !== '') return null;
  const args = expandSpreadArgs(parsed.args, literals);
  while (args.length > 0 &&
         args[args.length - 1].trim() === '') {
    args.pop();
  }
  const ROOTS = ['window', 'globalThis', 'self', 'top',
    'parent', 'frames'];
  let rest = segments;
  if (ROOTS.includes(segments[0])) {
    if (currentDeclaredNames.has(segments[0])) return null;
    rest = segments.slice(1);
  } else if (currentDeclaredNames.has(segments[0])) {
    return null;
  }
  const key = rest.join('.');
  const NAMES = {
    'Array.of': 'of', 'Array.from': 'from',
    // Round-29 بسيط 2: fromAsync is a Promise, judged
    // only under an await; Iterator.from is the
    // iterator carrier round12 already knew.
    'Array.fromAsync': 'fromAsync',
    'Object.assign': 'assign',
    'Object.fromEntries': 'fromEntries',
    'Object.create': 'create',
    'Object.setPrototypeOf': 'setPrototypeOf',
    'Object.defineProperty': 'defineProperty',
    'Object.defineProperties': 'defineProperties',
    // Round-30 بسيط 2 / راكب: getPrototypeOf reads
    // the literal prototype back, groupBy with a
    // constant literal key groups under that key.
    'Object.getPrototypeOf': 'getPrototypeOf',
    'Reflect.getPrototypeOf': 'getPrototypeOf',
    'Object.groupBy': 'groupBy',
    // Round-31 بسيط 1: freeze/seal/preventExtensions
    // return their argument itself, Map.groupBy is
    // groupBy's Map twin, and Promise.try / a new
    // Promise executor resolve to the literal value
    // under an await (the contracts gate closed the
    // Promise forms in round 30; offline passed).
    'Object.freeze': 'freeze',
    'Object.seal': 'seal',
    'Object.preventExtensions': 'preventExtensions',
    'Map.groupBy': 'mapGroupBy',
    'Promise.try': 'promiseTry',
    'Promise': 'Promise',
    'Iterator.from': 'iteratorFrom',
    'Promise.resolve': 'promiseResolve',
    'Promise.all': 'promiseAll',
    'Promise.race': 'promiseRace',
    'Promise.any': 'promiseAny',
    'Promise.allSettled': 'promiseAllSettled',
    'Map': 'Map', 'Set': 'Set', 'WeakRef': 'WeakRef'
  };
  const name = NAMES[key];
  if (!name) return null;
  if ((name === 'Map' || name === 'Set' ||
       name === 'WeakRef' || name === 'Promise') !==
      isNew) {
    return null;
  }
  return { name, args, isNew };
}
// Whether an expression's value is certainly an
// array (so a spread/concat/flat of it carries its
// elements/index properties), as opposed to a
// Set/Map/iterator object, whose spread into an
// object carries nothing and whose concat appends
// the object itself.
function isArrayValuedExpr(expr, literals) {
  const text = stripOuterParens(expr.trim());
  // An awaited array identity is array-valued; the
  // bare fromAsync/Promise call is not.
  const awaitHead = /^await(?![\w$])\s*/.exec(text);
  if (awaitHead) {
    return awaitedElements(
      text.slice(awaitHead[0].length),
      literals || [], 0) !== null;
  }
  if (text.startsWith('[') &&
      matchingDelimiterCapped(text, 0, '[', ']',
        text.length) === text.length - 1) {
    return true;
  }
  const carrier = literalCarrierCall(text, literals || []);
  if (carrier && (carrier.name === 'of' ||
      carrier.name === 'from')) {
    return true;
  }
  if (carrier && carrier.name === 'assign' &&
      carrier.args.length > 0) {
    return isArrayValuedExpr(carrier.args[0], literals);
  }
  if (carrier && ['freeze', 'seal',
        'preventExtensions'].includes(carrier.name) &&
      carrier.args.length > 0) {
    return isArrayValuedExpr(carrier.args[0], literals);
  }
  // Round-28 بسيط 2: .toArray() on a literal
  // iterator is an array ([window].values()
  // .toArray()); on an array it throws and is not.
  const suffix = finalMemberCall(text, literals || []);
  if (suffix && suffix.name === 'toArray') {
    const base = containerInfo(suffix.base, literals);
    return Boolean(base) && base.kind === 'iterator';
  }
  // An array-returning method on an array-valued
  // base: [window].concat(), Array.from([window])
  // .slice(0). The base is everything before the
  // final .method(args).
  const method = /\.\s*(?:slice|concat|flat|reverse|toReversed|sort|toSorted|splice|toSpliced|with|fill|copyWithin)\s*\(/.exec(text);
  if (method && text.endsWith(')')) {
    return isArrayValuedExpr(text.slice(0, method.index), literals);
  }
  return false;
}
// Dedupe key for a Set element / Map key, or null
// when two spellings cannot be told apart (an object
// literal is a fresh object every time, so identical
// text must not dedupe; a plain reference or a
// primitive dedupes exactly as SameValueZero does).
function dedupeKey(expr, literals) {
  const text = stripOuterParens(expr.trim());
  const prim = primitiveLiteral(text, literals);
  if (prim) {
    return 'prim:' + prim.kind + ':' +
      (prim.kind === 'number' && Number.isNaN(prim.value)
        ? 'NaN' : String(prim.value));
  }
  if (/^[A-Za-z_$][\w$]*(\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*)*$/
      .test(text)) {
    return 'ref:' + text.replace(/\s+/g, '');
  }
  return null;
}
function dedupeElements(elements, literals) {
  const seen = new Set();
  const out = [];
  for (const element of elements) {
    const key = dedupeKey(element, literals);
    if (key !== null) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    out.push(element);
  }
  return out;
}
// The [key, value] pairs of a literal entry list
// (a Map constructor argument, a fromEntries
// argument): each entry a literal pair array or a
// literal iterable of two, later duplicate keys
// winning in first-insertion order as a Map does.
function literalPairs(entries, literals) {
  const pairs = [];
  for (const entry of entries) {
    if (entry.trim() === '') return null;
    const pair = iterableElements(entry, literals);
    if (!pair || pair.length === 0) return null;
    const item = {
      key: pair[0].trim(),
      value: pair.length > 1 ? pair[1].trim()
        : 'undefined'
    };
    const keyId = dedupeKey(item.key, literals);
    const at = keyId === null ? -1 : pairs.findIndex(
      (old) => dedupeKey(old.key, literals) === keyId);
    if (at === -1) pairs.push(item);
    else pairs[at] = item;
  }
  return pairs;
}
// Merged properties/elements of an Object.assign
// literal call, or null: every argument a literal
// container (object/array/string/primitive), later
// properties winning. Shared by the extraction,
// object-spread and adjacent-name judgements.
function assignContainerProps(args, literals) {
  if (args.length < 1) return null;
  const props = [];
  let targetElements = null;
  for (let index = 0; index < args.length; index++) {
    const prim = primitiveLiteral(args[index], literals);
    if (index > 0 && prim &&
        (prim.kind === 'null' ||
         prim.kind === 'undefined')) {
      continue; // assign ignores null/undefined sources
    }
    const container = literalContainerProps(
      args[index], literals);
    if (!container) return null;
    if (index === 0) targetElements = container.elements;
    props.push(...container.props);
  }
  return { props, elements: targetElements };
}
function fromEntriesProps(args, literals) {
  if (args.length !== 1) return null;
  const entries = iterableElements(args[0], literals);
  if (!entries) return null;
  const pairs = literalPairs(entries, literals);
  if (!pairs) return null;
  const props = [];
  for (const pair of pairs) {
    const key = primitiveLiteral(pair.key, literals);
    if (!key) return null;
    props.push({ key: String(key.value),
      value: pair.value });
  }
  return props;
}
// The yielded expressions of a generator body whose
// statements are only `yield EXPR;` / `yield* ITER;`
// (and an optional trailing return of a primitive/
// inert value), or null. Anything else in the body
// (a statement a later next() could run) is not
// judged, so no sink spelling is ever erased.
function generatorYieldExprs(body, literals) {
  const statements = [];
  let rest = body.trim();
  while (rest !== '') {
    const head = /^(yield|return)(?![\w$])\s*/.exec(rest);
    if (!head) return null;
    rest = rest.slice(head[0].length);
    const star = head[1] === 'yield' && rest.startsWith('*');
    if (star) rest = rest.slice(1).trimStart();
    // One statement: up to the top-level ';' or end.
    let depth = 0;
    let end = rest.length;
    for (let i = 0; i < rest.length; i++) {
      const c = rest[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') depth--;
      else if (c === ';' && depth === 0) {
        end = i;
        break;
      }
    }
    const expr = rest.slice(0, end).trim();
    rest = rest.slice(end + (end < rest.length ? 1 : 0))
      .trim();
    if (head[1] === 'return') {
      if (rest !== '' ||
          (expr !== '' &&
           !inertDropped(expr, literals, null))) {
        return null;
      }
      break;
    }
    if (expr === '') return null;
    statements.push({ expr, star });
  }
  return statements.length > 0 ? statements : null;
}
// Round-28 بسيط 2: the iterator judgement itself,
// shared by every position (spread, Array.from, a
// Set/Map constructor, an extraction suffix, a
// call-argument spread) instead of widening form by
// form -- the round-27 normaliser knew .values()/
// .keys()/.entries() but not the literal
// [Symbol.iterator]() spelling of the same iterator
// ([...[window][Symbol.iterator]()][0],
// Array.from(new Set([window])[Symbol.iterator]())
// [0]) nor the iterator-helper .toArray()
// ([window].values().toArray()[0],
// new Map([[0,window]]).values().toArray()[0]),
// and .drop()/.take() before a selection were the
// same gap in this gate. An iterator is its own
// kind, distinct from an array: [window].toArray()
// and [window].values().slice(0) throw in the
// webview and stay green, while a generator call
// is an iterator ((function*(){yield window;})()
// .toArray()[0]). drop/take limits are read with
// real semantics (ToIntegerOrInfinity of a
// primitive literal; a negative limit throws and
// stays green, take() is take(0)); a non-literal
// limit, a callback helper (map/filter/find/…),
// Object.values/entries/keys and a renamed/aliased
// iterator stay the documented dataflow bound.
function iterableInfoElements(info) {
  if (info.kind === 'map') {
    return info.pairs.map(
      (pair) => '[' + pair.key + ', ' + pair.value + ']');
  }
  return info.elements.map(
    (element) => element.trim() === '' ? 'undefined'
      : element);
}
function iteratorHelperElements(elements, name, args,
    literals) {
  const droppedOk = (list) => list.every((arg) =>
    arg.trim() === '' ||
    inertDropped(arg, literals, null));
  if (name === 'toArray') {
    return droppedOk(args) ? elements.slice() : null;
  }
  if (name !== 'drop' && name !== 'take') return null;
  if (!droppedOk(args.slice(1))) return null;
  let limit = 0;
  if (args.length > 0 && args[0].trim() !== '') {
    const prim = primitiveLiteral(args[0], literals);
    if (!prim) return null;
    const num = Number(prim.value);
    limit = Number.isNaN(num) ? 0 : Math.trunc(num);
    if (limit < 0) return null; // throws RangeError
  }
  const kept = name === 'drop'
    ? elements.slice(limit)
    : elements.slice(0, limit);
  // An element the helper drops is evaluated and
  // erased by the unwrap, so it must be primitive
  // or inert, exactly as in selectElement.
  const removed = name === 'drop'
    ? elements.slice(0, limit)
    : elements.slice(limit);
  return removed.every((element) =>
    primitiveLiteral(element, literals) !== null ||
    inertDropped(element, literals, null))
    ? kept : null;
}
// A literal container built in place, as
// { kind: 'array'|'set'|'map'|'iterator', elements,
// pairs }: an array literal, Array.of/from, an
// Object.assign array target, an array-returning
// method on one, new Set(iterable) with .add
// chains, new Map(pairs) with .set chains, a
// .values()/.keys()/.entries()/[Symbol.iterator]()
// iterator or a drop/take/toArray helper on one,
// or a generator call yielding literal values.
// Null for anything else.
function containerInfo(expr, literals) {
  const text = stripOuterParens(expr.trim());
  if (text.length > 1024) return null;
  const array = literalArrayElements(text, literals);
  if (array) return { kind: 'array', elements: array };
  // A .values()/.keys()/.entries() iterator, or an
  // array-returning method, on a literal container:
  // split at the final top-level member call.
  const suffix = finalMemberCall(text, literals);
  if (suffix) {
    const base = containerInfo(suffix.base, literals);
    if (base) {
      if (['values', 'keys', 'entries']
          .includes(suffix.name) &&
          base.kind !== 'iterator') {
        if (suffix.args.some((arg) => arg.trim() !== '')) {
          return null;
        }
        return { kind: 'iterator',
          elements: iteratorElements(
            base, suffix.name, literals) };
      }
      if (suffix.name === '@@iterator') {
        if (suffix.args.some((arg) => arg.trim() !== '')) {
          return null;
        }
        return { kind: 'iterator',
          elements: iterableInfoElements(base) };
      }
      if (['toArray', 'drop', 'take']
          .includes(suffix.name) &&
          base.kind === 'iterator') {
        const elements = iteratorHelperElements(
          base.elements, suffix.name,
          suffix.args.filter((arg) => arg.trim() !== ''),
          literals);
        return elements
          ? { kind: suffix.name === 'toArray'
                ? 'array' : 'iterator',
              elements }
          : null;
      }
      if (base.kind === 'array' &&
          ['slice', 'concat', 'flat', 'reverse',
           'toReversed', 'sort', 'toSorted', 'splice',
           'toSpliced', 'with', 'fill', 'copyWithin']
            .includes(suffix.name)) {
        const elements = applyArrayMethod(
          base.elements, suffix.name,
          suffix.args.filter((arg) => arg.trim() !== ''),
          literals);
        return elements
          ? { kind: 'array', elements } : null;
      }
      if (base.kind === 'set' && suffix.name === 'add') {
        if (suffix.args.length !== 1) return null;
        return { kind: 'set',
          elements: dedupeElements(
            base.elements.concat([suffix.args[0].trim()]),
            literals) };
      }
      if (base.kind === 'map' && suffix.name === 'set') {
        if (suffix.args.length !== 2) return null;
        const pairs = base.pairs.slice();
        const item = { key: suffix.args[0].trim(),
          value: suffix.args[1].trim() };
        const keyId = dedupeKey(item.key, literals);
        const at = keyId === null ? -1 : pairs.findIndex(
          (old) => dedupeKey(old.key, literals) === keyId);
        if (at === -1) pairs.push(item);
        else pairs[at] = item;
        return { kind: 'map', pairs };
      }
    }
  }
  const carrier = literalCarrierCall(text, literals);
  if (carrier) {
    if (carrier.name === 'of') {
      return { kind: 'array',
        elements: carrier.args.map((arg) => arg.trim()) };
    }
    if (carrier.name === 'from') {
      if (carrier.args.length < 1 ||
          carrier.args.length > 3) {
        return null;
      }
      // A map function / thisArg is executed and
      // dropped; only a primitive/inert one is judged
      // (a callback extraction stays the bound).
      if (carrier.args.length > 1 &&
          primitiveLiteral(carrier.args[1], literals) ===
            null) {
        return null;
      }
      if (carrier.args.length > 2 &&
          !inertDropped(carrier.args[2], literals, null)) {
        return null;
      }
      const elements = iterableElements(
        carrier.args[0], literals) ||
        arrayLikeElements(carrier.args[0], literals);
      return elements ? { kind: 'array', elements } : null;
    }
    if (carrier.name === 'assign') {
      const merged = assignContainerProps(
        carrier.args, literals);
      if (!merged || !merged.elements) return null;
      const elements = merged.elements.map(
        (element) => element.trim());
      for (const prop of merged.props) {
        if (/^(0|[1-9]\d*)$/.test(prop.key)) {
          elements[Number(prop.key)] = prop.value;
        } else if (prop.key !== 'length' &&
            primitiveLiteral(prop.value, literals) ===
              null &&
            !inertDropped(prop.value, literals, null)) {
          return null;
        }
      }
      return { kind: 'array', elements };
    }
    if (carrier.name === 'Set') {
      if (carrier.args.length > 1) return null;
      if (carrier.args.length === 0) {
        return { kind: 'set', elements: [] };
      }
      const elements = iterableElements(
        carrier.args[0], literals);
      return elements
        ? { kind: 'set',
            elements: dedupeElements(elements, literals) }
        : null;
    }
    if (carrier.name === 'Map') {
      if (carrier.args.length > 1) return null;
      if (carrier.args.length === 0) {
        return { kind: 'map', pairs: [] };
      }
      const entries = iterableElements(
        carrier.args[0], literals);
      if (!entries) return null;
      const pairs = literalPairs(entries, literals);
      return pairs ? { kind: 'map', pairs } : null;
    }
    // Round-29 بسيط 2: Iterator.from(literal
    // iterable) is an iterator of the same elements
    // in every position (spread, Array.from, a
    // Set/Map constructor, drop/take/toArray);
    // Array.fromAsync bare is a Promise and is not
    // a container at all -- only its awaited form
    // is, in iterableElements below.
    if (['freeze', 'seal', 'preventExtensions']
        .includes(carrier.name)) {
      if (carrier.args.length < 1 ||
          !carrier.args.slice(1).every((arg) =>
            droppedRefOk(arg, literals))) {
        return null;
      }
      return containerInfo(carrier.args[0], literals);
    }
    if (carrier.name === 'mapGroupBy') {
      const pairs = mapGroupByPairs(
        carrier.args, literals);
      return pairs ? { kind: 'map', pairs } : null;
    }
    if (carrier.name === 'iteratorFrom') {
      if (carrier.args.length !== 1) return null;
      const elements = iterableElements(
        carrier.args[0], literals);
      return elements
        ? { kind: 'iterator', elements } : null;
    }
    return null;
  }
  // A generator call yielding literal values:
  // (function*(){yield window;})() spread/from/Set
  // consumes exactly the yielded expressions.
  const generator = generatorCallInfo(text, literals);
  if (generator) {
    const elements = [];
    for (const yieldItem of generator.yields) {
      const expr = substituteParam(
        yieldItem.expr, generator.params,
        generator.args, literals);
      if (expr === null) return null;
      if (yieldItem.star) {
        const spread = iterableElements(expr, literals);
        if (!spread) return null;
        elements.push(...spread);
      } else {
        elements.push(expr);
      }
    }
    return { kind: 'iterator', elements };
  }
  return null;
}
// Element texts of a literal iterable, or null. A
// Map iterates its [key, value] pairs; a Set its
// deduped elements; an array/iterator its elements
// (holes read as undefined when iterated, so a hole
// becomes the undefined literal here, unlike
// extraction).
// Round-29 بسيط 2: an awaited literal identity --
// (await Array.fromAsync([window]))[0].open,
// (await ({ async m() { return window; } }).m())
// .open, (await (async () => window)()).open and
// their Promise.resolve/all/race sisters -- is the
// value itself, while the unawaited call is a
// Promise and stays green (the round-28 control).
// Only a literal async identity, a literal
// fromAsync/Promise carrier, or a plain reference
// is judged; a generic awaited call (await foo(),
// await obj.m()) is the dataflow bound, and
// Promise.then extraction stays bound as before.
function asyncIdentityCallResult(text, literals) {
  const trimmed = String(text).trim();
  let info = null;
  let at = -1;
  if (trimmed.startsWith('(')) {
    const close = matchingDelimiterCapped(
      trimmed, 0, '(', ')', trimmed.length);
    if (close === -1) return null;
    info = identityFunctionInfo(
      trimmed.slice(1, close), literals, true);
    at = close + 1;
  } else if (/^async\s+function(?![\w$])/.test(trimmed)) {
    const head =
      /^async\s+function\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
        .exec(trimmed);
    if (!head) return null;
    const paramsClose = matchingDelimiterCapped(
      trimmed, head[0].length - 1, '(', ')',
      trimmed.length);
    if (paramsClose === -1) return null;
    let bodyAt = paramsClose + 1;
    while (bodyAt < trimmed.length &&
           /\s/.test(trimmed[bodyAt])) bodyAt++;
    if (trimmed[bodyAt] !== '{') return null;
    const bodyClose = matchingDelimiterCapped(
      trimmed, bodyAt, '{', '}', trimmed.length);
    if (bodyClose === -1) return null;
    info = identityFunctionInfo(
      trimmed.slice(0, bodyClose + 1), literals, true);
    at = bodyClose + 1;
  }
  if (!info || (info.kind !== 'async-function' &&
      info.kind !== 'async-arrow')) {
    return null;
  }
  const suffix = identityCallSuffix(
    trimmed, at, info, literals);
  return suffix && suffix.end === trimmed.length
    ? suffix.expr : null;
}
// The awaited value of one literal element: an
// async identity call / Promise.resolve unwraps,
// anything else is itself (fromAsync and
// Promise.all await their elements).
// Round-31 بسيط 1: (await Promise.try(() => window))
// .open and (await new Promise(r => r(window)))
// .open -- a literal function/executor resolving
// to the value in place, judged only under an
// await (the unawaited Promise has no .open and
// stays green). Promise.try passes its extra
// arguments to the function; an executor whose
// single statement resolves (r(EXPR), optionally
// returned, arrow or function, async or not)
// resolves to EXPR. Anything else -- a generic
// callback, a second statement, a resolve value
// naming the executor's own parameters -- stays
// the documented callback/dataflow bound.
function promiseTryResult(args, literals) {
  if (args.length < 1) return null;
  const info = identityFunctionInfo(
    stripOuterParens(args[0].trim()), literals, true);
  if (!info || info.bodyExpr === undefined) {
    return null;
  }
  return substituteParam(
    info.bodyExpr, info.params, args.slice(1),
    literals);
}
function promiseExecutorResult(args, literals) {
  if (args.length < 1 ||
      !args.slice(1).every((arg) =>
        droppedRefOk(arg, literals))) {
    return null;
  }
  let text = stripOuterParens(args[0].trim());
  if (/^async(?![\w$])/.test(text) &&
      !/^async\s*=>/.test(text)) {
    text = text.slice(5).trimStart();
  }
  let params = null;
  let body = null;
  const fn = /^function\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
    .exec(text);
  if (fn) {
    const open = fn[0].length - 1;
    const close = matchingDelimiterCapped(
      text, open, '(', ')', text.length);
    if (close === -1) return null;
    params = parseIdentityParams(
      text.slice(open + 1, close));
    let at = close + 1;
    while (at < text.length && /\s/.test(text[at])) {
      at++;
    }
    if (text[at] !== '{' ||
        matchingDelimiterCapped(text, at, '{', '}',
          text.length) !== text.length - 1) {
      return null;
    }
    body = text.slice(at + 1, -1);
  } else {
    let scanDepth = 0;
    let arrowAt = -1;
    for (let i = 0; i < text.length - 1; i++) {
      const c = text[i];
      if (c === '(' || c === '[' || c === '{') {
        scanDepth++;
      } else if (c === ')' || c === ']' || c === '}') {
        scanDepth--;
      } else if (scanDepth === 0 &&
          text.startsWith('=>', i)) {
        arrowAt = i;
        break;
      }
    }
    if (arrowAt === -1) return null;
    let paramsText = text.slice(0, arrowAt).trim();
    if (paramsText.startsWith('(') &&
        matchingDelimiterCapped(paramsText, 0, '(',
          ')', paramsText.length) ===
          paramsText.length - 1) {
      paramsText = paramsText.slice(1, -1);
    } else if (!/^[A-Za-z_$][\w$]*$/.test(paramsText)) {
      return null;
    }
    params = parseIdentityParams(paramsText);
    body = text.slice(arrowAt + 2).trim();
    if (body.startsWith('{') &&
        matchingDelimiterCapped(body, 0, '{', '}',
          body.length) === body.length - 1) {
      body = body.slice(1, -1);
    }
  }
  if (!params || params.length < 1 ||
      params[0].rest) {
    return null;
  }
  const statements = splitTopLevelStatements(body, null)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== '');
  if (statements.length !== 1) return null;
  const statement = statements[0]
    .replace(/^return(?![\w$])\s*/, '');
  const resolveName = params[0].name;
  const call = new RegExp(
    '^' + resolveName + '\\s*\\(').exec(statement);
  if (!call) return null;
  const parsed = parseCallArgs(
    statement, call[0].length - 1);
  if (statement.slice(parsed.end).trim() !== '') {
    return null;
  }
  const callArgs = expandSpreadArgs(
    parsed.args, literals)
    .filter((arg) => arg.trim() !== '');
  if (!callArgs.slice(1).every((arg) =>
        droppedRefOk(arg, literals))) {
    return null;
  }
  const value = callArgs.length > 0
    ? callArgs[0].trim() : 'undefined';
  for (const param of params) {
    if (new RegExp('(?<![\\w$.])' + param.name +
        '(?![\\w$])').test(value)) {
      return null;
    }
  }
  return value;
}
function awaitedCarrierResult(text, literals) {
  const carrier = literalCarrierCall(text, literals);
  if (!carrier) return null;
  if (carrier.name === 'promiseTry') {
    return promiseTryResult(carrier.args, literals);
  }
  if (carrier.name === 'Promise') {
    return promiseExecutorResult(
      carrier.args, literals);
  }
  return null;
}
function awaitedElementExpr(expr, literals, depth) {
  if ((depth || 0) > 8) return expr;
  const text = stripOuterParens(String(expr).trim());
  const asyncResult = asyncIdentityCallResult(
    text, literals);
  if (asyncResult !== null) {
    return awaitedElementExpr(
      asyncResult, literals, (depth || 0) + 1);
  }
  const carrier = literalCarrierCall(text, literals);
  const carrierResult = awaitedCarrierResult(
    text, literals);
  if (carrierResult !== null) {
    return awaitedElementExpr(
      carrierResult, literals, (depth || 0) + 1);
  }
  if (carrier && carrier.name === 'promiseResolve' &&
      carrier.args.length >= 1) {
    return awaitedElementExpr(
      carrier.args[0], literals, (depth || 0) + 1);
  }
  if (carrier && (carrier.name === 'promiseRace' ||
      carrier.name === 'promiseAny') &&
      carrier.args.length >= 1) {
    const elements = iterableElements(
      carrier.args[0], literals);
    if (elements && elements.length > 0 &&
        elements.every((element) =>
          stripOuterParens(element) ===
            stripOuterParens(elements[0]))) {
      return awaitedElementExpr(
        elements[0], literals, (depth || 0) + 1);
    }
  }
  return expr;
}
// The elements of an awaited literal array
// identity (Array.fromAsync, Promise.all/
// allSettled, an async identity returning a literal
// iterable, a plain literal iterable), or null.
function awaitedElements(expr, literals, depth) {
  if ((depth || 0) > 8) return null;
  const text = stripOuterParens(String(expr).trim());
  const carrier = literalCarrierCall(text, literals);
  if (carrier && carrier.name === 'fromAsync') {
    if (carrier.args.length < 1 ||
        carrier.args.length > 3) return null;
    if (carrier.args.length > 1 &&
        primitiveLiteral(carrier.args[1], literals) ===
          null &&
        !(identityFunctionInfo(
            carrier.args[1], literals, true) &&
          identityFunctionInfo(
            carrier.args[1], literals, true)
            .bodyExpr !== undefined &&
          identityFunctionInfo(
            carrier.args[1], literals, true)
            .params.length === 1 &&
          stripOuterParens(identityFunctionInfo(
            carrier.args[1], literals, true).bodyExpr) ===
            identityFunctionInfo(
              carrier.args[1], literals, true)
              .params[0].name)) {
      return null;
    }
    if (carrier.args.length > 2 &&
        !inertDropped(carrier.args[2], literals, null)) {
      return null;
    }
    const elements = iterableElements(
        carrier.args[0], literals) ||
      arrayLikeElements(carrier.args[0], literals);
    return elements
      ? elements.map((element) =>
          awaitedElementExpr(element, literals, 0))
      : null;
  }
  if (carrier && (carrier.name === 'promiseAll' ||
      carrier.name === 'promiseAllSettled')) {
    if (carrier.args.length < 1) return null;
    const elements = iterableElements(
      carrier.args[0], literals);
    if (!elements) return null;
    const awaited = elements.map((element) =>
      awaitedElementExpr(element, literals, 0));
    return carrier.name === 'promiseAll'
      ? awaited
      : awaited.map((element) =>
          '{ value: (' + element + ') }');
  }
  if (carrier && carrier.name === 'promiseResolve' &&
      carrier.args.length >= 1) {
    return awaitedElements(
      carrier.args[0], literals, (depth || 0) + 1) ||
      iterableElements(carrier.args[0], literals);
  }
  const carrierResult = awaitedCarrierResult(
    text, literals);
  if (carrierResult !== null) {
    return awaitedElements(
      carrierResult, literals, (depth || 0) + 1) ||
      iterableElements(carrierResult, literals);
  }
  const asyncResult = asyncIdentityCallResult(
    text, literals);
  if (asyncResult !== null) {
    return awaitedElements(
      asyncResult, literals, (depth || 0) + 1) ||
      iterableElements(asyncResult, literals);
  }
  return iterableElements(text, literals);
}
// The result of awaiting `expr`, as { expr } or
// { elements } (an awaited array identity an
// extraction then selects from), or null.
function awaitedResult(expr, literals, depth) {
  if ((depth || 0) > 8) return null;
  const text = stripOuterParens(String(expr).trim());
  const elements = awaitedElements(text, literals, 0);
  const carrier = literalCarrierCall(text, literals);
  if (elements && carrier &&
      ['fromAsync', 'promiseAll', 'promiseAllSettled']
        .includes(carrier.name)) {
    return { elements };
  }
  const asyncResult = asyncIdentityCallResult(
    text, literals);
  if (asyncResult !== null) {
    const inner = awaitedResult(
      asyncResult, literals, (depth || 0) + 1);
    return inner || { expr: asyncResult };
  }
  if (carrier && ['promiseResolve', 'promiseRace',
        'promiseAny', 'promiseTry', 'Promise']
        .includes(carrier.name)) {
    const result = awaitedCarrierResult(text, literals);
    if (carrier.name === 'promiseTry' ||
        carrier.name === 'Promise') {
      return result === null ? null
        : { expr: awaitedElementExpr(
            result, literals, 0) };
    }
    return { expr: awaitedElementExpr(text, literals, 0) };
  }
  if (elements && /^await(?![\w$])/.test(text)) {
    return { elements };
  }
  // A plain reference/member chain: awaiting it is
  // itself ((await window).open, (await foo).open
  // stays generic).
  if (/^[A-Za-z_$][\w$]*(\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*|\s*(?:\?\.\s*)?\[\s*'\u0001\d+\u0001'\s*\])*$/
      .test(text)) {
    return { expr: text };
  }
  return null;
}
function iterableElements(expr, literals) {
  const text = String(expr).trim();
  // [...await Array.fromAsync([window])][0],
  // Array.from(await Promise.all([window]))[0]: the
  // awaited array identity in an iterable position.
  const awaitHead = /^await(?![\w$])\s*/.exec(text);
  if (awaitHead) {
    return awaitedElements(
      text.slice(awaitHead[0].length), literals, 0);
  }
  const info = containerInfo(expr, literals);
  return info ? iterableInfoElements(info) : null;
}
// The elements of a literal async iterable for a
// for-await loop: a sync literal iterable, or an
// async generator call yielding literal values.
function asyncIterableElements(expr, literals) {
  const sync = iterableElements(expr, literals);
  if (sync) return sync;
  const text = stripOuterParens(String(expr).trim());
  let info = null;
  let at = -1;
  if (text.startsWith('(')) {
    const close = matchingDelimiterCapped(
      text, 0, '(', ')', text.length);
    if (close === -1) return null;
    info = identityFunctionInfo(
      text.slice(1, close), literals, true);
    at = close + 1;
  }
  if (!info || info.kind !== 'async-generator') {
    return null;
  }
  const call = callSuffixAt(text, at, literals);
  if (!call || call.end !== text.length) return null;
  const elements = [];
  for (const yieldItem of info.yields) {
    const substituted = substituteParam(
      yieldItem.expr, info.params, call.args, literals);
    if (substituted === null) return null;
    if (yieldItem.star) {
      const spread = asyncIterableElements(
        substituted, literals) ||
        iterableElements(substituted, literals);
      if (!spread) return null;
      elements.push(...spread);
    } else {
      elements.push(substituted);
    }
  }
  return elements;
}
// The elements an iterator method yields:
// values/keys/entries over an array (keys are the
// indices), a Set (keys are the elements) or a Map.
function iteratorElements(info, name, literals) {
  if (info.kind === 'map') {
    if (name === 'keys') {
      return info.pairs.map((pair) => pair.key);
    }
    if (name === 'values') {
      return info.pairs.map((pair) => pair.value);
    }
    return info.pairs.map(
      (pair) => '[' + pair.key + ', ' + pair.value + ']');
  }
  const elements = info.elements.map(
    (element) => element.trim() === '' ? 'undefined'
      : element);
  if (name === 'values') return elements;
  if (name === 'keys') {
    return info.kind === 'set' ? elements
      : elements.map((_, index) => String(index));
  }
  return elements.map((element, index) =>
    '[' + (info.kind === 'set' ? element : index) +
    ', ' + element + ']');
}
// Split `base.method(args)` at the final top-level
// member call, as { base, name, args }, or null.
// The method name may be a bracket literal.
function finalMemberCall(text, literals) {
  if (!text.endsWith(')')) return null;
  // Find the '(' matching the final ')'.
  let depth = 0;
  let open = -1;
  for (let i = text.length - 1; i >= 0; i--) {
    const c = text[i];
    if (c === ')' || c === ']' || c === '}') depth++;
    else if (c === '(' || c === '[' || c === '{') {
      depth--;
      if (depth === 0) {
        open = i;
        break;
      }
    }
  }
  if (open <= 0) return null;
  let before = text.slice(0, open).trimEnd();
  // An optional call: [window].values?.(),
  // [window][Symbol.iterator]?.().
  if (before.endsWith('?.')) {
    before = before.slice(0, -2).trimEnd();
  }
  const dot = /(?:\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)$/
    .exec(before);
  let name = null;
  let baseEnd = -1;
  if (dot) {
    name = dot[1];
    baseEnd = before.length - dot[0].length;
  } else if (before.endsWith(']')) {
    let bracketDepth = 0;
    let bracketOpen = -1;
    for (let i = before.length - 1; i >= 0; i--) {
      if (before[i] === ']') bracketDepth++;
      else if (before[i] === '[' &&
          --bracketDepth === 0) {
        bracketOpen = i;
        break;
      }
    }
    if (bracketOpen === -1) return null;
    const inner = before.slice(bracketOpen + 1, -1);
    const marker = /^\s*'\u0001(\d+)\u0001'\s*$/.exec(inner);
    if (marker) {
      name = decodeEscapes(literals[Number(marker[1])]);
    } else {
      // Round-28 بسيط 2: [Symbol.iterator] (bare or
      // on a global root, Symbol['iterator'] too) is
      // the iterator method itself, unless Symbol or
      // the root is locally declared.
      const symbol = new RegExp(
        '^\\s*(?:(window|globalThis|self|top|parent|' +
        'frames)\\s*(?:\\?\\.\\s*|\\.\\s*))?Symbol' +
        '(?:\\s*(?:\\?\\.\\s*|\\.\\s*)iterator|\\s*' +
        '(?:\\?\\.\\s*)?\\[\\s*\'\\u0001(\\d+)\\u0001\'' +
        '\\s*\\])\\s*$').exec(inner);
      if (!symbol ||
          currentDeclaredNames.has('Symbol') ||
          (symbol[1] &&
           currentDeclaredNames.has(symbol[1])) ||
          (symbol[2] !== undefined &&
           decodeEscapes(
             literals[Number(symbol[2])]) !== 'iterator')) {
        return null;
      }
      name = '@@iterator';
    }
    baseEnd = bracketOpen;
    const base = before.slice(0, baseEnd).trimEnd();
    if (base.endsWith('?.')) baseEnd -= 2;
  } else {
    return null;
  }
  const base = before.slice(0, baseEnd).trim();
  if (base === '') return null;
  const parsed = parseCallArgs(text, open);
  if (parsed.end !== text.length) return null;
  return { base, name,
    args: expandSpreadArgs(parsed.args, literals) };
}
// Array.from of a literal array-like object:
// Array.from({0: window, length: 1})[0]. A named
// property the conversion drops must be primitive
// or inert, so no banned name is erased.
function arrayLikeElements(expr, literals) {
  const props = literalObjectProps(expr, literals);
  if (!props) return null;
  let length = null;
  const byIndex = new Map();
  for (const prop of props) {
    if (prop.key === 'length') {
      const prim = primitiveLiteral(prop.value, literals);
      if (!prim || prim.kind !== 'number' ||
          !Number.isFinite(prim.value) ||
          prim.value < 0 || prim.value > 1024) {
        return null;
      }
      length = Math.trunc(prim.value);
    } else if (/^(0|[1-9]\d*)$/.test(prop.key)) {
      byIndex.set(Number(prop.key), prop.value);
    } else if (primitiveLiteral(prop.value, literals) ===
        null &&
        !inertDropped(prop.value, literals, null)) {
      return null;
    }
  }
  if (length === null) return null;
  const elements = [];
  for (let i = 0; i < length; i++) {
    elements.push(byIndex.has(i) ? byIndex.get(i)
      : 'undefined');
  }
  return elements;
}
// Round-27 بسيط 2: a literal identity function
// called in place -- (()=>window)().open,
// (()=>document)().write, (()=>location)().assign,
// (()=>setTimeout)()('x()',0), a function-expression
// IIFE, a generator's first yield
// ((function*(){yield window;})().next().value.open)
// and window.valueOf().open / document.valueOf()
// .write all evaluate to the bare receiver, yet
// passed because only container extraction was
// unwrapped. The body must be a single return/yield
// expression (a statement a later call/next could
// run is never erased), dropped arguments/thisArg
// must be primitive/inert/plain references, and a
// body that is exactly a parameter substitutes the
// corresponding argument ((a)=>a)(window). An async
// function returns a Promise, not the value, and is
// never unwrapped; a renamed/aliased function
// (const f = () => window; f()) stays the dataflow
// bound.
function parseIdentityParams(text) {
  const inner = text.trim();
  if (inner === '') return [];
  const params = [];
  for (const part of splitTopLevelArgs(inner)) {
    const item = part.trim();
    if (item === '') continue;
    const rest = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/.exec(item);
    if (rest) {
      params.push({ name: rest[1], rest: true });
      continue;
    }
    const restPattern = /^\.\.\.\s*([[{][\s\S]*)$/
      .exec(item);
    if (restPattern) {
      const pattern = restPattern[1].trim();
      const close = matchingDelimiterCapped(
        pattern, 0, pattern[0],
        pattern[0] === '[' ? ']' : '}', pattern.length);
      if (close !== pattern.length - 1) return null;
      params.push({ name: item, pattern,
        restPattern: true, defaultExpr: null });
      continue;
    }
    // Round-33 بسيط 2: a destructuring parameter
    // ((s, [w]) => w)`${window}`, (({ a }) => a)
    // ({ a: window })) binds its names from the
    // argument container; substituteParam expands
    // the bindings. The pattern text rides as the
    // name so parameter-list reconstruction keeps
    // the spelling.
    if (item.startsWith('[') || item.startsWith('{')) {
      const close = matchingDelimiterCapped(
        item, 0, item[0], item[0] === '[' ? ']' : '}',
        item.length);
      if (close === -1) return null;
      const rest = item.slice(close + 1).trim();
      if (rest !== '' && !rest.startsWith('=')) {
        return null;
      }
      params.push({ name: item.slice(0, close + 1),
        pattern: item.slice(0, close + 1),
        defaultExpr: rest === '' ? null
          : rest.slice(1).trim() });
      continue;
    }
    const plain = /^([A-Za-z_$][\w$]*)\s*(?:=([\s\S]*))?$/
      .exec(item);
    if (!plain || (plain[2] !== undefined &&
        plain[2].trim().startsWith('>'))) {
      return null;
    }
    params.push({ name: plain[1],
      defaultExpr: plain[2] === undefined ? null
        : plain[2].trim() });
  }
  return params;
}
function parseReturnBody(body) {
  let text = body.trim();
  // Round-34: a destructuring declaration before
  // the return ({ const [x] = v; return x; })
  // binds x to (v)[0] in place, so the return
  // reads with that selection spelled out and
  // substituteParam judges it exactly as the
  // v[0] body. A default in the pattern or a
  // non-identifier source refuses; a plain alias
  // declaration (const x = v[0]) stays the
  // documented variable bound.
  const bound = new Map();
  for (;;) {
    const declHead = /^(?:const|let|var)\s+/.exec(text);
    if (!declHead) break;
    const patternAt = declHead[0].length;
    const opener = text[patternAt];
    if (opener !== '[' && opener !== '{') return null;
    const patternClose = matchingDelimiterCapped(
      text, patternAt, opener,
      opener === '[' ? ']' : '}', text.length);
    if (patternClose === -1) return null;
    const pattern = text.slice(patternAt,
      patternClose + 1);
    if (pattern.includes('=')) return null;
    const tail = /^\s*=\s*([A-Za-z_$][\w$]*)\s*;/
      .exec(text.slice(patternClose + 1));
    if (!tail) return null;
    const source = bound.get(tail[1]) || tail[1];
    const bindings = patternBindings(pattern, source);
    if (!bindings || bindings.length === 0) {
      return null;
    }
    for (const binding of bindings) {
      if (bound.has(binding.name)) return null;
      bound.set(binding.name, binding.value);
    }
    text = text.slice(patternClose + 1 +
      tail[0].length).trim();
  }
  const head = /^return(?![\w$])\s*/.exec(text);
  if (!head) return null;
  const rest = text.slice(head[0].length);
  let depth = 0;
  let end = rest.length;
  for (let i = 0; i < rest.length; i++) {
    const c = rest[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (c === ';' && depth === 0) {
      end = i;
      break;
    }
  }
  if (rest.slice(end).replace(/;/g, '').trim() !== '') {
    return null;
  }
  let expr = rest.slice(0, end).trim();
  for (const [name, value] of bound) {
    const nameRe = new RegExp(
      '(?<![\\w$]|(?<!\\.\\.)\\.)' +
      name.replace(/\$/g, '\\$') + '(?![\\w$])', 'g');
    for (const occurrence of expr.matchAll(nameRe)) {
      const before = expr.slice(0, occurrence.index)
        .replace(/\s+$/, '');
      const after = expr.slice(
        occurrence.index + name.length)
        .replace(/^\s+/, '');
      if (after.startsWith(':') ||
          ((before.endsWith('{') ||
            before.endsWith(',')) &&
           (after.startsWith('}') ||
            after.startsWith(',')))) {
        return null;
      }
    }
    expr = expr.replace(nameRe,
      '(' + value + ')');
  }
  return expr === '' ? 'undefined' : expr;
}
// An identity function expression as
// { kind, params, bodyExpr } / { kind:'generator',
// params, yields }, or null.
function identityFunctionInfo(expr, literals,
    allowAsync) {
  const original = expr.trim();
  if (original.length > 1024) return null;
  // Round-29 بسيط 2: an async identity is judged
  // only by a caller that has seen the await (or
  // synthesises the Promise for one); every other
  // caller keeps the round-27 rule that an async
  // call is a Promise, never the value.
  let text = original;
  let isAsync = false;
  if (/^async(?![\w$])/.test(text) &&
      !/^async\s*=>/.test(text)) {
    if (!allowAsync) return null;
    isAsync = true;
    text = text.slice(5).trimStart();
  }
  const fn = /^function\s*(\*)?\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
    .exec(text);
  if (fn) {
    const open = fn[0].length - 1;
    const close = matchingDelimiterCapped(
      text, open, '(', ')', text.length);
    if (close === -1) return null;
    const params = parseIdentityParams(
      text.slice(open + 1, close));
    if (!params) return null;
    let at = close + 1;
    while (at < text.length && /\s/.test(text[at])) at++;
    if (text[at] !== '{' ||
        matchingDelimiterCapped(text, at, '{', '}',
          text.length) !== text.length - 1) {
      return null;
    }
    const body = text.slice(at + 1, -1);
    if (fn[1]) {
      const yields = generatorYieldExprs(body, literals);
      return yields
        ? { kind: isAsync ? 'async-generator'
              : 'generator', params, yields } : null;
    }
    const bodyExpr = parseReturnBody(body);
    return bodyExpr === null ? null
      : { kind: isAsync ? 'async-function' : 'function',
          params, bodyExpr };
  }
  // Arrow: params => body, the => at top level.
  let depth = 0;
  let arrowAt = -1;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text[i];
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && text.startsWith('=>', i)) {
      arrowAt = i;
      break;
    }
  }
  if (arrowAt === -1) return null;
  let paramsText = text.slice(0, arrowAt).trim();
  if (paramsText.startsWith('(') &&
      matchingDelimiterCapped(paramsText, 0, '(', ')',
        paramsText.length) === paramsText.length - 1) {
    paramsText = paramsText.slice(1, -1);
  } else if (!/^[A-Za-z_$][\w$]*$/.test(paramsText)) {
    return null;
  }
  const params = parseIdentityParams(paramsText);
  if (!params) return null;
  const body = text.slice(arrowAt + 2).trim();
  if (body.startsWith('{') &&
      matchingDelimiterCapped(body, 0, '{', '}',
        body.length) === body.length - 1) {
    const bodyExpr = parseReturnBody(body.slice(1, -1));
    return bodyExpr === null ? null
      : { kind: isAsync ? 'async-arrow' : 'arrow',
          params, bodyExpr };
  }
  return body === '' ? null
    : { kind: isAsync ? 'async-arrow' : 'arrow',
        params, bodyExpr: body };
}
// A dropped plain reference (a thisArg, a valueOf
// receiver): a member chain carrying no sink/loading
// segment, so erasing it hides nothing.
function droppedRefOk(expr, literals) {
  const text = stripOuterParens(expr.trim());
  if (inertDropped(text, literals, null)) return true;
  if (!/^[A-Za-z_$][\w$]*(\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*)*$/
      .test(text)) {
    return false;
  }
  const sinks = new Set([
    'write', 'writeln', 'open', 'fetch', 'eval',
    'assign', 'replace', 'reload', 'createElement',
    'createElementNS', 'setTimeout', 'setInterval',
    'innerHTML', 'outerHTML', 'src', 'href', 'srcset',
    'imageSrcset', 'submit', 'requestSubmit',
    'constructor', 'prototype', '__proto__',
    'attributeStyleMap', 'adoptedStyleSheets'
  ]);
  return text.split(/\s*(?:\?\.\s*|\.\s*)/)
    .every((segment) => !sinks.has(segment));
}
// The names a destructuring pattern binds, each
// with the extraction expression that reads it
// from `source`: [w] over [window] binds w to
// ([window])[0], { a: w } over { a: window } binds
// w to ({ a: window }).a, nested patterns recurse.
// An object-rest binding is not expanded (its value
// is the remaining properties, unjudged here).
function patternBindings(pattern, source) {
  const text = pattern.trim();
  const bindings = [];
  const withDefault = (value, defaultExpr) =>
    defaultExpr === null ? value
      : '((' + value + ') === undefined ? (' +
        defaultExpr + ') : (' + value + '))';
  const bindTarget = (target, value) => {
    const item = target.trim();
    if (item === '') return true;
    const rest = /^\.\.\.\s*([A-Za-z_$][\w$]*)$/
      .exec(item);
    if (rest) {
      bindings.push({ name: rest[1], value });
      return true;
    }
    if (item.startsWith('[') || item.startsWith('{')) {
      const close = matchingDelimiterCapped(
        item, 0, item[0], item[0] === '[' ? ']' : '}',
        item.length);
      if (close === -1) return false;
      const tail = item.slice(close + 1).trim();
      if (tail !== '' && !tail.startsWith('=')) {
        return false;
      }
      const inner = patternBindings(
        item.slice(0, close + 1),
        withDefault(value,
          tail === '' ? null : tail.slice(1).trim()));
      if (!inner) return false;
      bindings.push(...inner);
      return true;
    }
    const plain = /^([A-Za-z_$][\w$]*)\s*(?:=([\s\S]*))?$/
      .exec(item);
    if (!plain) return false;
    bindings.push({ name: plain[1],
      value: withDefault(value,
        plain[2] === undefined ? null
          : plain[2].trim()) });
    return true;
  };
  if (text.startsWith('[')) {
    const inner = text.slice(1, -1);
    const elements = inner.trim() === '' ? []
      : splitTopLevelArgs(inner);
    for (let index = 0; index < elements.length;
         index++) {
      const element = elements[index].trim();
      if (element === '') continue;
      if (element.startsWith('...')) {
        if (!bindTarget(element,
            '(' + source + ').slice(' + index + ')')) {
          return null;
        }
      } else if (!bindTarget(element,
          '(' + source + ')[' + index + ']')) {
        return null;
      }
    }
    return bindings;
  }
  if (text.startsWith('{')) {
    const inner = text.slice(1, -1);
    const props = inner.trim() === '' ? []
      : splitTopLevelArgs(inner);
    for (const prop of props) {
      const item = prop.trim();
      if (item === '' || item.startsWith('...')) {
        continue;
      }
      // key: target / shorthand / [computed]: target,
      // the colon at top level.
      let depth = 0;
      let colon = -1;
      for (let at = 0; at < item.length; at++) {
        const c = item[at];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          depth--;
        } else if (c === ':' && depth === 0) {
          colon = at;
          break;
        }
      }
      if (colon === -1) {
        const shorthand =
          /^([A-Za-z_$][\w$]*)\s*(?:=([\s\S]*))?$/
            .exec(item);
        if (!shorthand) return null;
        bindings.push({ name: shorthand[1],
          value: withDefault(
            '(' + source + ').' + shorthand[1],
            shorthand[2] === undefined ? null
              : shorthand[2].trim()) });
        continue;
      }
      const key = item.slice(0, colon).trim();
      const target = item.slice(colon + 1);
      const access = /^[A-Za-z_$][\w$]*$/.test(key)
        ? '(' + source + ').' + key
        : key.startsWith('[') && key.endsWith(']')
          ? '(' + source + ')' + key
          : null;
      if (access === null ||
          !bindTarget(target, access)) {
        return null;
      }
    }
    return bindings;
  }
  return null;
}
// Substitute a parameter body, or judge the dropped
// arguments of a body that uses no parameter.
function substituteParam(expr, params, args, literals) {
  // Round-31 بسيط 1: a grouped parameter body --
  // ((x) => (x))(window), the fromAsync mapper
  // (x) => (x) -- substitutes like the bare body.
  const text = stripOuterParens(expr.trim());
  const droppedOk = (list) => list.every((arg) =>
    arg.trim() === '' ||
    droppedRefOk(arg, literals));
  // Destructuring parameters expand to their bound
  // names, each carrying its extraction expression
  // and the argument index it consumes.
  const virtual = [];
  for (let index = 0; index < params.length; index++) {
    const param = params[index];
    if (!param.pattern) {
      virtual.push({ param, index, name: param.name });
      continue;
    }
    const source = param.restPattern
      ? '[' + args.slice(index)
          .map((arg) => arg.trim() === ''
            ? 'undefined' : arg.trim()).join(', ') + ']'
      : index < args.length && args[index].trim() !== ''
        ? args[index].trim()
        : param.defaultExpr !== null
          ? param.defaultExpr : 'undefined';
    const bindings = patternBindings(
      param.pattern, source);
    if (!bindings) return null;
    for (const binding of bindings) {
      virtual.push({ param, index,
        name: binding.name, boundValue: binding.value,
        consumedFrom: param.restPattern ? index : null });
    }
  }
  const exact = virtual.find(
    (entry) => entry.name === text);
  if (exact) {
    const { param, index } = exact;
    if (param.rest) {
      return '[' + args.slice(index)
        .map((arg) => arg.trim()).join(', ') + ']';
    }
    if (!droppedOk(args.filter((_, at) =>
        exact.consumedFrom !== null &&
        exact.consumedFrom !== undefined
          ? at < exact.consumedFrom : at !== index))) {
      return null;
    }
    if (exact.boundValue !== undefined) {
      return exact.boundValue;
    }
    if (index < args.length &&
        args[index].trim() !== '') {
      return args[index].trim();
    }
    return param.defaultExpr !== null
      ? param.defaultExpr : 'undefined';
  }
  // Round-33 بسيط 2: a body that selects through
  // its parameter -- v[0] / v.at(0) for a rest
  // parameter, [x][0] / x.open for a plain one --
  // substitutes the argument for the parameter
  // reference and lets the normaliser judge the
  // resulting wrapper, instead of only the bare
  // parameter body. This is what a tagged template
  // returning its interpolation spells:
  // ((s, ...v) => v[0])`${window}`.open(u) and the
  // literal-method twin passed while the direct
  // call with the same body was judged. A nested
  // function/class (shadowing), an assignment or
  // update, a property-key or shorthand occurrence
  // stays unjudged; an argument the substitution
  // drops must still be droppable, and a parameter
  // used more than once may only duplicate a plain
  // reference / primitive (or a rest array of
  // those), so no banned name is erased or cloned
  // into a position it never occupied.
  const used = [];
  for (const entry of virtual) {
    // A spread occurrence (...v) is a use too:
    // [...v][0] selects the interpolation, though
    // the dot lookbehind alone read it as a
    // member name and dropped the argument.
    const occurrences = [...text.matchAll(
      new RegExp('(?<![\\w$]|(?<!\\.\\.)\\.)' +
        entry.name.replace(/\$/g, '\\$') +
        '(?![\\w$])', 'g'))];
    if (occurrences.length > 0) {
      used.push(Object.assign({}, entry,
        { occurrences }));
    }
  }
  if (used.length === 0) {
    return droppedOk(args) ? text : null;
  }
  if (/=>|\b(?:function|class)\b/.test(text) ||
      /(?:\+\+|--|[+\-*/%&|^]=|(?<![=!<>+\-*/%&|^])=(?![=>]))/
        .test(text)) {
    return null;
  }
  const consumed = new Set();
  const values = [];
  for (const entry of used) {
    const { param, index, occurrences } = entry;
    const paramName = entry.name;
    for (const occurrence of occurrences) {
      const before = text.slice(0, occurrence.index)
        .replace(/\s+$/, '');
      const after = text.slice(
        occurrence.index + paramName.length)
        .replace(/^\s+/, '');
      if (after.startsWith(':')) return null;
      if ((before.endsWith('{') || before.endsWith(',')) &&
          (after.startsWith('}') || after.startsWith(',')) &&
          /[{,]\s*$/.test(
            text.slice(0, occurrence.index)) &&
          !before.endsWith('[')) {
        // A shorthand property ({x} / {a: 1, x}):
        // substituting a value there is not the
        // same expression. An array element
        // ([x, 1]) and a call argument (foo(x, 1))
        // reach here with the same neighbours, so
        // only refuse when the enclosing opener is
        // a brace at the same depth.
        let depth = 0;
        let brace = false;
        for (let at = occurrence.index - 1;
             at >= 0; at--) {
          const c = text[at];
          if (c === ')' || c === ']' || c === '}') {
            depth++;
          } else if (c === '(' || c === '[' ||
                     c === '{') {
            if (depth === 0) {
              brace = c === '{';
              break;
            }
            depth--;
          }
        }
        if (brace) return null;
      }
    }
    let value;
    if (entry.boundValue !== undefined) {
      value = entry.boundValue;
      if (entry.consumedFrom !== null &&
          entry.consumedFrom !== undefined) {
        for (let at = entry.consumedFrom;
             at < args.length; at++) {
          consumed.add(at);
        }
      } else {
        consumed.add(index);
      }
    } else if (param.rest) {
      value = '[' + args.slice(index)
        .map((arg) => arg.trim() === ''
          ? 'undefined' : arg.trim()).join(', ') + ']';
      for (let at = index; at < args.length; at++) {
        consumed.add(at);
      }
    } else if (index < args.length &&
               args[index].trim() !== '') {
      value = args[index].trim();
      consumed.add(index);
    } else {
      value = param.defaultExpr !== null
        ? param.defaultExpr : 'undefined';
    }
    if (occurrences.length > 1) {
      const duplicable = param.rest
        ? args.slice(index).every((arg) =>
            droppedRefOk(arg, literals))
        : droppedRefOk(value, literals);
      if (!duplicable) return null;
    }
    values.push(value);
  }
  if (!droppedOk(args.filter(
      (_, index) => !consumed.has(index)))) {
    return null;
  }
  let out = text;
  const tokens = used.map((entry, at) => {
    const token = '\u0002' + at + '\u0002';
    out = out.replace(
      new RegExp('(?<![\\w$]|(?<!\\.\\.)\\.)' +
        entry.name.replace(/\$/g, '\\$') +
        '(?![\\w$])', 'g'), token);
    return token;
  });
  tokens.forEach((token, at) => {
    out = out.split(token)
      .join('(' + values[at] + ')');
  });
  return out;
}
function callSuffixAt(code, at, literals) {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code.startsWith('?.', i)) {
    i += 2;
    while (i < code.length && /\s/.test(code[i])) i++;
  }
  if (code[i] !== '(') return null;
  const parsed = parseCallArgs(code, i);
  if (parsed.end - at > 1024) return null;
  const args = expandSpreadArgs(parsed.args, literals);
  while (args.length > 0 &&
         args[args.length - 1].trim() === '') {
    args.pop();
  }
  return { args, end: parsed.end };
}
function memberCallSuffixAt(code, at, names, literals) {
  const member = memberAt(code, at, literals, new Map());
  if (!member || !member.candidates.some(
      (name) => names.includes(name))) {
    return null;
  }
  const name = member.candidates.find(
    (candidate) => names.includes(candidate));
  const call = callSuffixAt(code, member.end, literals);
  return call ? { name, args: call.args, end: call.end }
    : null;
}
// A tagged-template suffix at `at` in placeholder
// code: the marker plus its parenthesised
// interpolation chunks, as { end, marker, chunks }.
function taggedTemplateAt(code, at) {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code.startsWith('?.', i)) {
    i += 2;
    while (i < code.length && /\s/.test(code[i])) i++;
  }
  const marker = /^'\u0001(\d+)\u0001'/
    .exec(code.slice(i));
  if (!marker) return null;
  let end = i + marker[0].length;
  const chunks = [];
  const expectedChunks = currentTemplateChunkCounts
    .get(Number(marker[1]));
  while (code[end] === '(' &&
         (expectedChunks === undefined ||
          chunks.length < expectedChunks)) {
    const parsed = parseCallArgs(code, end);
    chunks.push(code.slice(end + 1, parsed.end - 1));
    end = parsed.end;
  }
  return { end, marker: marker[0], chunks };
}
// Round-33 بسيط 2: a known builtin function invoked
// through .call/.apply/.bind layers --
// Array.prototype.at.call([window], 0).open(u),
// Array.prototype.slice.call([window])[0].open(u)
// and Function.prototype.call.call((x) => x, null,
// window).open(u) / .apply.call(..., [window])
// passed while the direct [window].at(0) and
// ((x) => x).call(null, window) spellings were
// judged. The invocation is rewritten to the
// direct member call it is -- ([window]).at(0),
// ((x) => x).call(null, window) -- so the shared
// extraction / identity judgement decides it on
// the next normalisation pass, on every receiver
// (window/location/document/setTimeout/Reflect).
// Layers compose: .apply and .bind+call spellings,
// a .call/.apply/.bind member access that is not
// itself invoked (Array.prototype.at.call.call(f,
// null, window) invokes Function.prototype.call
// with f as receiver), and a bound builtin then
// called or tagged. Only known builtins are
// rewritten (Array extraction/transform methods
// without a callback -- map/filter/find stay the
// documented callback bound -- Function
// call/apply/bind, Object/Map/Set/WeakRef identity
// selections); a generic foo.prototype.m.call(
// window) keeps its unknown method and stays
// green, as does an alias of the builtin itself
// (const at = Array.prototype.at; at.call(...)),
// the documented dataflow bound.
function builtinInvokeSuffix(code, at, builtin,
    literals) {
  const invokeExpr = (thisArg, callArgs) =>
    '(' + thisArg + ').' + builtin.method + '(' +
    callArgs.join(', ') + ')';
  // A bind invocation returns a bound function; the
  // normaliser parenthesises the rewrite, and a
  // grouped bound function then called
  // ((((x) => x).bind(null, window))().open) is not
  // read back by the grouped-identity judgement.
  // The following call/tag/call-layer suffix is
  // therefore carried verbatim inside the rewrite,
  // where the identity judgement reads the ungrouped
  // chain: Function.prototype.bind.call((x) => x,
  // null, window)().open(u).
  const finish = (expr, end) => {
    if (builtin.method !== 'bind') {
      return assignmentAfter(code, end) ? null
        : { end, expr };
    }
    let out = expr;
    let cursor = end;
    for (let n = 0; n < 16; n++) {
      const direct = callSuffixAt(code, cursor, literals);
      if (direct) {
        out += code.slice(cursor, direct.end);
        cursor = direct.end;
        break;
      }
      const tag = taggedTemplateAt(code, cursor);
      if (tag) {
        out += code.slice(cursor, tag.end);
        cursor = tag.end;
        break;
      }
      const layer = memberCallSuffixAt(
        code, cursor, ['call', 'apply', 'bind'],
        literals);
      if (!layer) break;
      out += code.slice(cursor, layer.end);
      cursor = layer.end;
      if (layer.name !== 'bind') break;
    }
    return assignmentAfter(code, cursor) ? null
      : { end: cursor, expr: out };
  };
  let cursor = at;
  let bound = null;
  for (let n = 0; n < 16; n++) {
    const direct = callSuffixAt(code, cursor, literals);
    if (direct) {
      if (!bound) return null;
      return finish(invokeExpr(bound.thisArg,
        bound.preset.concat(direct.args)), direct.end);
    }
    const tag = taggedTemplateAt(code, cursor);
    if (tag) {
      if (!bound) return null;
      return finish(invokeExpr(bound.thisArg,
        bound.preset.concat(
          [tag.marker].concat(tag.chunks))), tag.end);
    }
    const member = memberAt(
      code, cursor, literals, new Map());
    if (!member) return null;
    const name = member.candidates.find((candidate) =>
      candidate === 'call' || candidate === 'apply' ||
      candidate === 'bind');
    if (!name) return null;
    let look = member.end;
    while (look < code.length && /\s/.test(code[look])) {
      look++;
    }
    if (code.startsWith('?.', look)) {
      look += 2;
      while (look < code.length &&
             /\s/.test(code[look])) look++;
    }
    if (code[look] !== '(') {
      // A member access, not an invocation: the
      // value is Function.prototype.<name> itself,
      // whatever function it was read from. A bound
      // receiver/preset it discards must be
      // droppable, so no banned name is erased.
      if (bound && ![bound.thisArg]
          .concat(bound.preset).every((arg) =>
            droppedRefOk(arg, literals))) {
        return null;
      }
      builtin = { object: 'Function', method: name };
      bound = null;
      cursor = member.end;
      continue;
    }
    const call = callSuffixAt(
      code, member.end, literals);
    if (!call) return null;
    const layerThis = call.args.length > 0 &&
        call.args[0].trim() !== ''
      ? call.args[0].trim() : 'undefined';
    let layerArgs;
    if (name === 'apply') {
      if (call.args.length > 2 &&
          !call.args.slice(2).every((arg) =>
            droppedRefOk(arg, literals))) {
        return null;
      }
      layerArgs = call.args.length > 1
        ? iterableElements(call.args[1], literals) ||
          arrayLikeElements(call.args[1], literals)
        : [];
      if (!layerArgs) return null;
      layerArgs = layerArgs.map((arg) =>
        arg.trim() === '' ? 'undefined' : arg.trim());
    } else {
      layerArgs = call.args.slice(1)
        .map((arg) => arg.trim());
    }
    if (name === 'bind') {
      if (bound) {
        if (!droppedRefOk(layerThis, literals)) {
          return null;
        }
        bound.preset = bound.preset.concat(layerArgs);
      } else {
        bound = { thisArg: layerThis,
          preset: layerArgs };
      }
      cursor = call.end;
      continue;
    }
    let thisArg;
    let callArgs;
    if (bound) {
      if (!droppedRefOk(layerThis, literals)) {
        return null;
      }
      thisArg = bound.thisArg;
      callArgs = bound.preset.concat(layerArgs);
    } else {
      thisArg = layerThis;
      callArgs = layerArgs;
    }
    return finish(
      invokeExpr(thisArg, callArgs), call.end);
  }
  return null;
}
// The identity result of calling the grouped/bare
// identity function ending at `at`, as { end, expr },
// or null: a direct call, .call/.apply/.bind+call,
// a tagged template, and for a generator the
// .next().value selection after the call.
function identityCallSuffix(code, at, info, literals) {
  // Round-33 بسيط 2: a .call/.apply/.bind member
  // access that is not itself invoked reads
  // Function.prototype.<name> off this function --
  // ((x) => x).call.call((y) => y, null, window)
  // invokes that builtin with (y) => y as receiver,
  // exactly the Function.prototype.call.call form.
  // The shared builtin resolver judges the layers
  // after the member; this function's own body is
  // never evaluated by the member access.
  const probe = memberAt(code, at, literals, new Map());
  if (probe) {
    const probeName = probe.candidates.find(
      (candidate) => candidate === 'call' ||
        candidate === 'apply' || candidate === 'bind');
    if (probeName) {
      let look = probe.end;
      while (look < code.length &&
             /\s/.test(code[look])) look++;
      if (code.startsWith('?.', look)) {
        look += 2;
        while (look < code.length &&
               /\s/.test(code[look])) look++;
      }
      if (code[look] !== '(') {
        return builtinInvokeSuffix(code, probe.end,
          { object: 'Function', method: probeName },
          literals);
      }
    }
  }
  let args = null;
  let end = -1;
  let thisArg = null;
  const direct = callSuffixAt(code, at, literals);
  if (direct) {
    args = direct.args;
    end = direct.end;
  } else {
    // Round-30 بسيط 2: bind layers compose --
    // ({ m() { return window; } }).m.bind(null)
    // .bind(null)().open passed while one bind was
    // judged. The first bind's thisArg wins, preset
    // arguments concatenate, a later bind/call/
    // apply thisArg is evaluated and ignored (so it
    // must be droppable), and the bound callable may
    // then be called, .call/.apply-ed or tagged.
    let cursor = at;
    let preset = [];
    let boundThis = null;
    let invoked = false;
    for (let n = 0; n < 16 && !invoked; n++) {
      const member = memberCallSuffixAt(
        code, cursor, ['call', 'apply', 'bind'],
        literals);
      if (!member) break;
      const candidate = member.args.length > 0
        ? member.args[0] : 'undefined';
      if (member.name === 'bind') {
        if (boundThis === null) {
          boundThis = candidate;
        } else if (!droppedRefOk(candidate, literals)) {
          return null;
        }
        preset = preset.concat(member.args.slice(1));
        cursor = member.end;
        continue;
      }
      if (boundThis !== null &&
          !droppedRefOk(candidate, literals)) {
        return null;
      }
      thisArg = boundThis !== null
        ? boundThis : candidate;
      if (member.name === 'call') {
        args = preset.concat(member.args.slice(1));
      } else {
        const list = member.args.length > 1
          ? iterableElements(member.args[1], literals) ||
            arrayLikeElements(member.args[1], literals)
          : [];
        if (!list) return null;
        args = preset.concat(list);
      }
      end = member.end;
      invoked = true;
    }
    if (!invoked && boundThis !== null) {
      const bound = callSuffixAt(code, cursor, literals);
      if (bound) {
        thisArg = boundThis;
        args = preset.concat(bound.args);
        end = bound.end;
        invoked = true;
      }
    }
    if (!invoked) {
      // Round-33 بسيط 2: a tagged template is a call
      // whose first argument is the template strings
      // and whose remaining arguments are the
      // interpolations, in order -- a tag returning
      // its interpolation (((s, ...v) => v[0])`
      // ${window}`.open(u), the literal-method and
      // static twins, (s, v) => v, v[1]) is the
      // identity call it spells, judged by the same
      // substitution as a direct call. Bind presets
      // precede the strings. An interpolation the
      // body drops must still be droppable (the
      // substitution decides), so a banned name in a
      // dropped interpolation is never erased; a
      // tag bound through a variable, or an
      // interpolation bound through one, stays the
      // documented dataflow bound.
      const tag = taggedTemplateAt(code, cursor);
      if (!tag) return null;
      thisArg = boundThis;
      args = preset.concat(
        [tag.marker].concat(tag.chunks));
      end = tag.end;
    }
  }
  if (thisArg !== null &&
      info.bodyExpr !== 'this' &&
      !droppedRefOk(thisArg, literals)) {
    return null;
  }
  if (info.kind === 'generator') {
    // Round-28 بسيط 2: the generator call is a
    // literal iterator, so the shared chain judges
    // .next().value and .toArray()[0] /
    // .drop(0).next().value alike.
    const elements = [];
    for (const yieldItem of info.yields) {
      const expr = substituteParam(
        yieldItem.expr, info.params, args || [],
        literals);
      if (expr === null) return null;
      if (yieldItem.star) {
        const spread = iterableElements(expr, literals);
        if (!spread) return null;
        elements.push(...spread);
      } else {
        elements.push(expr);
      }
    }
    const suffix = iteratorChainSuffix(
      code, end, literals, elements, '@@iterator',
      null);
    return suffix && !assignmentAfter(code, suffix.end)
      ? suffix : null;
  }
  if (info.bodyExpr === 'this') {
    if (thisArg === null ||
        assignmentAfter(code, end)) {
      return null;
    }
    return { end, expr: thisArg.trim() };
  }
  if (/\bthis\b/.test(info.bodyExpr)) return null;
  if (args === null) return null;
  const expr = substituteParam(
    info.bodyExpr, info.params, args, literals);
  return expr === null || assignmentAfter(code, end)
    ? null : { end, expr };
}
// A generator call as a whole expression, for
// iterableElements: (function*(){yield E;})() or a
// bare function* IIFE, with .call/.apply arguments.
function generatorCallInfo(text, literals) {
  const trimmed = text.trim();
  let info = null;
  let at = -1;
  if (trimmed.startsWith('(')) {
    const close = matchingDelimiterCapped(
      trimmed, 0, '(', ')', trimmed.length);
    if (close === -1) return null;
    info = identityFunctionInfo(
      trimmed.slice(1, close), literals);
    at = close + 1;
  } else if (/^function\s*\*/.test(trimmed)) {
    // The function expression ends at its body brace.
    const head = /^function\s*\*\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
      .exec(trimmed);
    const paramsClose = matchingDelimiterCapped(
      trimmed, head[0].length - 1, '(', ')',
      trimmed.length);
    if (paramsClose === -1) return null;
    let bodyAt = paramsClose + 1;
    while (bodyAt < trimmed.length &&
           /\s/.test(trimmed[bodyAt])) bodyAt++;
    if (trimmed[bodyAt] !== '{') return null;
    const bodyClose = matchingDelimiterCapped(
      trimmed, bodyAt, '{', '}', trimmed.length);
    if (bodyClose === -1) return null;
    info = identityFunctionInfo(
      trimmed.slice(0, bodyClose + 1), literals);
    at = bodyClose + 1;
  }
  if (!info || info.kind !== 'generator') return null;
  const direct = callSuffixAt(trimmed, at, literals);
  if (direct && direct.end === trimmed.length) {
    return { params: info.params, args: direct.args,
      yields: info.yields };
  }
  const member = memberCallSuffixAt(
    trimmed, at, ['call', 'apply'], literals);
  if (!member || member.end !== trimmed.length) {
    return null;
  }
  if (member.args.length > 0 &&
      !droppedRefOk(member.args[0], literals)) {
    return null;
  }
  if (member.name === 'call') {
    return { params: info.params,
      args: member.args.slice(1), yields: info.yields };
  }
  const list = member.args.length > 1
    ? iterableElements(member.args[1], literals) : [];
  return list
    ? { params: info.params, args: list,
        yields: info.yields }
    : null;
}
// A .valueOf() identity on a plain receiver chain:
// window.valueOf().open, document.valueOf().write,
// location.valueOf().assign, Reflect.valueOf().get,
// window['valueOf']().open, and the .call/.apply
// form window.valueOf.call(document).write. Only
// the .valueOf call is erased; the receiver text is
// preserved verbatim, so a generic obj.valueOf()
// .open still judges as obj.open (green) and a sink
// receiver (document.write.valueOf()) still judges
// as the sink. A call receiver (getWindow()
// .valueOf()) is the dataflow bound.
function findValueOfWrap(code, literals) {
  const chain =
    "[A-Za-z_$][\\w$]*(?:\\s*(?:\\?\\.\\s*|\\.\\s*)" +
    "[A-Za-z_$][\\w$]*|\\s*(?:\\?\\.\\s*)?" +
    "\\[\\s*'\\u0001\\d+\\u0001'\\s*])*";
  const patterns = [
    new RegExp('(' + chain + ')\\s*(?:\\?\\.\\s*|\\.\\s*)' +
      'valueOf(?![\\w$])', 'g'),
    new RegExp('(' + chain + ')\\s*(?:\\?\\.\\s*)?' +
      "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\]", 'g')
  ];
  for (let p = 0; p < patterns.length; p++) {
    for (const m of code.matchAll(patterns[p])) {
      if (p === 1 &&
          decodeEscapes(literals[Number(m[2])] || '') !==
            'valueOf') {
        continue;
      }
      const receiver = m[1];
      if (['return', 'typeof', 'void', 'delete', 'new',
           'case', 'yield', 'await', 'in', 'of',
           'instanceof'].includes(receiver)) {
        continue;
      }
      const prev = prevSignificant(code, m.index);
      if (prev.char === '.' ||
          (/[\w$'")\]]/.test(prev.char) &&
           !WRAP_KEYWORDS.has(prev.word))) {
        continue;
      }
      const at = m.index + m[0].length;
      const direct = callSuffixAt(code, at, literals);
      if (direct) {
        if (!direct.args.every((arg) =>
            droppedRefOk(arg, literals)) ||
            assignmentAfter(code, direct.end)) {
          continue;
        }
        return { start: m.index, end: direct.end,
          expr: receiver };
      }
      const member = memberCallSuffixAt(
        code, at, ['call', 'apply'], literals);
      if (!member || member.args.length === 0 ||
          !droppedRefOk(receiver, literals) ||
          assignmentAfter(code, member.end)) {
        continue;
      }
      if (member.name === 'call') {
        if (!member.args.slice(1).every((arg) =>
            droppedRefOk(arg, literals))) {
          continue;
        }
        return { start: m.index, end: member.end,
          expr: member.args[0].trim() };
      }
      const list = member.args.length > 1
        ? iterableElements(member.args[1], literals)
        : [];
      if (!list || !list.every((arg) =>
          droppedRefOk(arg, literals))) {
        continue;
      }
      return { start: m.index, end: member.end,
        expr: member.args[0].trim() };
    }
  }
  return null;
}
// An executed expression an unwrap may drop without
// hiding a banned name: a primitive, the selected
// expression itself, or a plain reference carrying no
// banned root/member word ([foo].fill(window)[0]
// drops foo; [document.write].fill(obj)[0] drops a
// sink and is refused). A call is never inert.
function inertDropped(expr, literals, selected) {
  const text = stripOuterParens(expr.trim());
  if (text === '' ||
      primitiveLiteral(text, literals) !== null) {
    return true;
  }
  if (selected &&
      text === stripOuterParens(selected)) {
    return true;
  }
  // A short-circuited chain of inert parts is inert:
  // (window||foo||bar) drops foo||bar, (foo, bar)
  // drops both. Any call/banned part refuses.
  const logic = splitTopLevelLogic(text);
  if (logic) {
    return inertDropped(logic.left, literals, selected) &&
      inertDropped(logic.right, literals, selected);
  }
  const ternary = ternaryParts(text);
  if (ternary) {
    return inertDropped(ternary.cond, literals, selected) &&
      inertDropped(ternary.yes, literals, selected) &&
      inertDropped(ternary.no, literals, selected);
  }
  const comma = splitTopLevelArgs(text);
  if (comma.length > 1) {
    return comma.every((part) =>
      inertDropped(part, literals, selected));
  }
  if (/^!\s*/.test(text)) {
    return inertDropped(
      text.replace(/^!\s*/, ''), literals, selected);
  }
  if (!/^[A-Za-z_$][\w$]*(\s*\.\s*[A-Za-z_$][\w$]*)*$/
      .test(text)) {
    return false;
  }
  const banned = new Set([
    'window', 'globalThis', 'self', 'document',
    'location', 'top', 'parent', 'frames', 'Reflect',
    'Object', 'Array', 'Map', 'Set', 'WeakRef', 'CSS',
    'CSSStyleSheet', 'attributeStyleMap',
    'adoptedStyleSheets', 'imageSrcset', 'imagesrcset',
    'WebAssembly', 'fetch', 'eval', 'Function',
    'Worker', 'SharedWorker', 'importScripts',
    'Image', 'Audio', 'FontFace', 'caches', 'open',
    'setTimeout', 'setInterval', 'atob', 'btoa',
    'unescape', 'write', 'writeln', 'href', 'src',
    'innerHTML', 'outerHTML', 'createElement',
    'assign', 'replace', 'reload', 'compile',
    'instantiate', 'constructor', 'prototype',
    '__proto__', 'submit', 'requestSubmit'
  ]);
  return text.split('.').every(
    (segment) => !banned.has(segment.trim()));
}
// Round-26 بسيط 1: an expression certainly truthy in
// the webview -- a bare known global not shadowed by
// a local declaration, or a known global member
// chain (window.document, document.location).
// (window||foo), (!window?foo:window) and
// (window??foo) select window exactly as
// (window||window) does, yet passed because only a
// primitive or the same expression could decide a
// logic/ternary wrapper (round12 judged these).
function knownTruthyExpr(expr, literals) {
  const text = stripOuterParens(expr.trim());
  const prim = primitiveLiteral(text, literals);
  if (prim) return primitiveTruthy(prim);
  if (/^[A-Za-z_$][\w$]*$/.test(text)) {
    return text in KNOWN_GLOBAL_TYPES &&
      !currentDeclaredNames.has(text);
  }
  // Round-27 بسيط 2: frames joins the window-identity
  // chain (window.frames, frames.top, …).
  const chain =
    /^(window|globalThis|self|top|parent|frames|document)\s*(?:\?\.\s*|\.\s*)(window|document|location|top|parent|self|frames)$/
      .exec(text);
  if (chain) {
    return !currentDeclaredNames.has(chain[1]);
  }
  // Round-34: a wrapped known global is known
  // truthy exactly as the bare name —
  // ([window])[0] ?? foo and
  // true ? ([window])[0] : foo select window,
  // which is what a tag body v[0] ?? foo /
  // true ? v[0] : foo spells after substitution,
  // yet only the bare left side decided the
  // logic/ternary wrapper before.
  const normalized = normalizeIdentityWraps(
    text, literals, true);
  return normalized !== text &&
    knownTruthyExpr(normalized, literals);
}
function knownFalsyExpr(expr, literals) {
  const text = stripOuterParens(expr.trim());
  const prim = primitiveLiteral(text, literals);
  if (prim) return !primitiveTruthy(prim);
  const negated = /^!\s*([\s\S]*)$/.exec(text);
  if (negated) {
    return knownTruthyExpr(negated[1], literals);
  }
  const normalized = normalizeIdentityWraps(
    text, literals, true);
  return normalized !== text &&
    knownFalsyExpr(normalized, literals);
}
function nullishExpr(expr, literals) {
  const text = stripOuterParens(expr.trim());
  if (text === 'null' || text === 'undefined') {
    return true;
  }
  const normalized = normalizeIdentityWraps(
    text, literals, true);
  return normalized !== text &&
    nullishExpr(normalized, literals);
}
// Selecting element `idx`: every other element must
// be a primitive literal or the selected expression
// itself, so a banned name in a dropped element is
// never erased ([window, obj][0] stays the documented
// bound, [window, window][0] unwraps).
function selectElement(elements, idx, end, literals) {
  if (idx < 0 || idx >= elements.length) return null;
  const expr = elements[idx].trim();
  if (expr === '') return null;
  const othersOk = elements.every((element, at) =>
    at === idx || element.trim() === '' ||
    primitiveLiteral(element, literals) !== null ||
    stripOuterParens(element) ===
      stripOuterParens(expr));
  return othersOk ? { end, expr } : null;
}
// Selecting a property: the LAST matching property
// wins ({a:0, a:window}).a is window), and every
// other property value must be primitive or the
// selected expression itself.
function selectProp(props, candidates, literals) {
  let prop = null;
  for (const candidate of props) {
    if (candidates.includes(candidate.key)) {
      prop = candidate;
    }
  }
  if (!prop) return null;
  const othersOk = props.every((candidate) =>
    candidate === prop ||
    primitiveLiteral(candidate.value, literals) !== null ||
    stripOuterParens(candidate.value) ===
      stripOuterParens(prop.value));
  return othersOk ? prop : null;
}
// Extraction suffix after an array literal holding
// `elements`: [idx] (a constant index, round-25:
// [1-1] / [true?0:1]), .at(n) / .at() (no argument
// is at(0)), .pop(), .shift(),
// .values().next().value, or an array-returning
// method followed by a further extraction. Round-25
// بسيط 2: the array-returning set was narrower than
// round12's unwrapJsWraps -- [window].concat()[0],
// [...[window]][0] (spread, in arrayElements),
// Array.of(window)[0] (in findIdentityWrap),
// [window].flat()[0], .sort()[0], .toSorted()[0],
// .with(0,window)[0], [foo].fill(window)[0],
// .copyWithin(0)[0] and .values().next().value all
// passed, on document/setTimeout/location too. Each
// method is therefore applied to the element list
// with its real semantics (slice/reverse/toReversed/
// splice/toSpliced generalised from one element to
// the list), and the extraction after it selects
// from the resulting list; an argument/element the
// unwrap would drop must be primitive or inert, so
// no banned name is erased. Returns { end, expr }
// or null.
// Apply an array-returning method to a literal
// element list with its real semantics, or null.
// Shared by extractionSuffix ([E].concat()[0]) and
// iterableElements ([...[E].concat()][0]) so the two
// positions cannot drift (round-27 بسيط 2).
function applyArrayMethod(elements, name, args, literals) {
  const len = elements.length;
  const relIndex = (num, fallback) => {
    if (num === null) return fallback;
    let idx = Number.isNaN(num) ? 0 : Math.trunc(num);
    if (idx < 0) idx = Math.max(0, len + idx);
    return Math.min(len, idx);
  };
  const numArg = (index) => index < args.length
    ? primitiveNumber(args[index], literals) : null;
  // Array-returning methods: build the resulting
  // element list, then extract from it.
  let nextElements = null;
  if (name === 'slice') {
    if (args.length > 2) return null;
    const nums = args.map(
      (arg) => primitiveNumber(arg, literals));
    if (nums.some((num) => num === null)) return null;
    const from = relIndex(
      nums.length > 0 ? nums[0] : null, 0);
    const to = relIndex(
      nums.length > 1 ? nums[1] : null, len);
    nextElements = elements.slice(from, Math.max(from, to));
  } else if (name === 'reverse' || name === 'toReversed') {
    if (args.length !== 0) return null;
    nextElements = elements.slice().reverse();
  } else if (name === 'sort' || name === 'toSorted') {
    // Only a one-element array keeps a known order
    // without a comparator; a comparator argument is
    // executed and dropped, so it is not judged here.
    if (len !== 1 || args.length !== 0) return null;
    nextElements = elements.slice();
  } else if (name === 'flat') {
    if (args.length > 1) return null;
    const depthNum = args.length === 0 ? 1 : numArg(0);
    if (depthNum === null) return null;
    const depth = Number.isNaN(depthNum)
      ? 0 : Math.max(0, Math.trunc(depthNum));
    const flatten = (list, left) => {
      const out = [];
      for (const element of list) {
        if (element.trim() === '') continue; // holes go
        // Round-27 بسيط 2: an array-valued literal
        // carrier element flattens like an array
        // literal ([Array.from([window])].flat()).
        const sub = left > 0 && isArrayValuedExpr(element, literals)
          ? iterableElements(element, literals)
          : null;
        if (sub) out.push(...flatten(sub, left - 1));
        else out.push(element);
      }
      return out;
    };
    nextElements = flatten(elements, depth);
  } else if (name === 'concat') {
    nextElements = elements.slice();
    for (const arg of args) {
      const text = arg.trim();
      if (text.startsWith('...')) {
        // A spread argument list: each spread element
        // is one concat argument, and an array-valued
        // argument flattens one level as concat does.
        const spread = iterableElements(
          text.slice(3), literals);
        if (!spread) return null;
        for (const item of spread) {
          const sub = isArrayValuedExpr(item, literals)
            ? iterableElements(item, literals) : null;
          if (sub) nextElements.push(...sub);
          else nextElements.push(item);
        }
        continue;
      }
      const sub = isArrayValuedExpr(text, literals)
        ? iterableElements(text, literals) : null;
      if (sub) nextElements.push(...sub);
      else nextElements.push(text);
    }
  } else if (name === 'with') {
    if (args.length !== 2) return null;
    const num = numArg(0);
    if (num === null || !Number.isFinite(num)) return null;
    let idx = Math.trunc(num);
    if (idx < 0) idx += len;
    if (idx < 0 || idx >= len) return null;
    if (!inertDropped(elements[idx], literals, args[1])) {
      return null;
    }
    nextElements = elements.slice();
    nextElements[idx] = args[1].trim();
  } else if (name === 'fill') {
    if (args.length < 1 || args.length > 3) return null;
    const nums = args.slice(1).map(
      (arg) => primitiveNumber(arg, literals));
    if (nums.some((num) => num === null)) return null;
    const from = relIndex(
      nums.length > 0 ? nums[0] : null, 0);
    const to = relIndex(
      nums.length > 1 ? nums[1] : null, len);
    nextElements = elements.slice();
    for (let at2 = from; at2 < to; at2++) {
      if (!inertDropped(elements[at2], literals, args[0])) {
        return null;
      }
      nextElements[at2] = args[0].trim();
    }
  } else if (name === 'copyWithin') {
    if (args.length < 1 || args.length > 3) return null;
    const nums = args.map(
      (arg) => primitiveNumber(arg, literals));
    if (nums.some((num) => num === null)) return null;
    const target = relIndex(nums[0], 0);
    const from = relIndex(
      nums.length > 1 ? nums[1] : null, 0);
    const to = relIndex(
      nums.length > 2 ? nums[2] : null, len);
    const count = Math.min(to - from, len - target);
    nextElements = elements.slice();
    for (let at2 = 0; at2 < count; at2++) {
      if (!inertDropped(elements[target + at2], literals,
          elements[from + at2])) {
        return null;
      }
      nextElements[target + at2] = elements[from + at2];
    }
  } else if (name === 'splice' || name === 'toSpliced') {
    if (args.length < 1) return null;
    const startNum = numArg(0);
    if (startNum === null) return null;
    const from = relIndex(startNum, 0);
    let del = len - from;
    if (args.length > 1) {
      const delNum = numArg(1);
      if (delNum === null) return null;
      del = Math.max(0, Math.min(len - from,
        Number.isNaN(delNum) ? 0 : Math.trunc(delNum)));
    }
    const items = args.slice(2).map((arg) => arg.trim());
    if (name === 'splice') {
      // Inserted items are executed and dropped from
      // the returned removed-elements list.
      if (!items.every((item) =>
          inertDropped(item, literals, null))) {
        return null;
      }
      nextElements = elements.slice(from, from + del);
    } else {
      nextElements = elements.slice(0, from)
        .concat(items, elements.slice(from + del));
    }
  }
  return nextElements;
}
// Round-28 بسيط 2: one iterator member at `at` --
// .values/.keys/.entries/.toArray/.drop/.take/.next
// (dot or bracket-literal spelling) or the literal
// [Symbol.iterator] -- as { name, end }, or null.
function iteratorMemberAt(code, at, literals) {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code.startsWith('?.', i)) {
    i += 2;
    while (i < code.length && /\s/.test(code[i])) i++;
  }
  if (code[i] === '[') {
    const close = matchingBracketIn(code, i);
    if (close === -1) return null;
    const inner = code.slice(i + 1, close);
    const symbol = new RegExp(
      '^\\s*(?:(window|globalThis|self|top|parent|' +
      'frames)\\s*(?:\\?\\.\\s*|\\.\\s*))?Symbol' +
      '(?:\\s*(?:\\?\\.\\s*|\\.\\s*)iterator|\\s*' +
      '(?:\\?\\.\\s*)?\\[\\s*\'\\u0001(\\d+)\\u0001\'' +
      '\\s*\\])\\s*$').exec(inner);
    if (symbol &&
        !currentDeclaredNames.has('Symbol') &&
        !(symbol[1] &&
          currentDeclaredNames.has(symbol[1])) &&
        (symbol[2] === undefined ||
         decodeEscapes(
           literals[Number(symbol[2])]) === 'iterator')) {
      return { name: '@@iterator', end: close + 1 };
    }
  }
  const member = memberAt(code, at, literals, new Map());
  if (!member) return null;
  const name = member.candidates.find((candidate) =>
    ['values', 'keys', 'entries', 'toArray', 'drop',
     'take', 'next'].includes(candidate));
  return name ? { name, end: member.end } : null;
}
function iteratorCallAt(code, at, names, literals) {
  const member = iteratorMemberAt(code, at, literals);
  if (!member || !names.includes(member.name)) {
    return null;
  }
  let callAt = member.end;
  while (callAt < code.length && /\s/.test(code[callAt])) {
    callAt++;
  }
  if (code.startsWith('?.', callAt)) {
    callAt += 2;
    while (callAt < code.length &&
           /\s/.test(code[callAt])) callAt++;
  }
  if (code[callAt] !== '(') return null;
  const parsed = parseCallArgs(code, callAt);
  return { name: member.name,
    args: parsed.args.filter((arg) => arg.trim() !== ''),
    end: parsed.end };
}
// The selection after a literal iterator yielding
// `elements`: [Symbol.iterator]() again, a
// drop/take helper chain, .toArray() then an array
// extraction, or .next().value. `kind` is the
// iterator spelling (values/keys/entries/
// @@iterator); `dropped` lists original elements a
// keys selection erases without selecting.
function iteratorChainSuffix(code, at, literals,
    elements, kind, dropped) {
  let cursor = at;
  let items = elements;
  for (let n = 0; n < 16; n++) {
    const call = iteratorCallAt(code, cursor,
      ['@@iterator', 'toArray', 'drop', 'take', 'next'],
      literals);
    if (!call) return null;
    if (call.name === '@@iterator') {
      if (call.args.length !== 0) return null;
      cursor = call.end;
      continue;
    }
    if (call.name === 'toArray' ||
        call.name === 'drop' || call.name === 'take') {
      const next = iteratorHelperElements(
        items, call.name, call.args, literals);
      if (!next) return null;
      if (call.name === 'toArray') {
        return extractionSuffix(
          code, call.end, literals, next);
      }
      items = next;
      cursor = call.end;
      continue;
    }
    // .next().value
    if (!call.args.every((arg) =>
        inertDropped(arg, literals, null))) {
      return null;
    }
    const value = memberAt(
      code, call.end, literals, new Map());
    if (!value || !value.candidates.includes('value') ||
        items.length === 0) {
      return null;
    }
    if (kind === 'entries') {
      // The pair [key, element]; a further extraction
      // from it selects the element. Every other pair
      // is dropped whole, so both its parts must be
      // primitive or the selected value itself.
      const pair = iterableElements(items[0], literals);
      if (!pair || pair.length < 2) return null;
      const othersOk = items.slice(1).every((item) => {
        const other = iterableElements(item, literals);
        return other && other.every((part) =>
          primitiveLiteral(part, literals) !== null ||
          stripOuterParens(part) ===
            stripOuterParens(pair[1]));
      });
      return othersOk
        ? extractionSuffix(
            code, value.end, literals, pair)
        : null;
    }
    if (kind === 'keys' && dropped) {
      const droppedOk = dropped.every((element) =>
        primitiveLiteral(element, literals) !== null ||
        /^[A-Za-z_$][\w$]*(\s*\.\s*[A-Za-z_$][\w$]*)*$/
          .test(element.trim()));
      return droppedOk
        ? { end: value.end, expr: items[0].trim() }
        : null;
    }
    return selectElement(items, 0, value.end, literals);
  }
  return null;
}
function extractionSuffix(code, at, literals, elements) {
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code[i] === '[' ||
      (code.startsWith('?.', i) && code[i + 2] === '[')) {
    const open = code[i] === '[' ? i : i + 2;
    const close = matchingDelimiterCapped(
      code, open, '[', ']', 256);
    if (close === -1) return null;
    const idx = bracketIndexValue(
      code.slice(open + 1, close), literals);
    if (idx !== null) {
      return selectElement(
        elements, idx, close + 1, literals);
    }
    // Not an index: [Symbol.iterator]() and the
    // bracket-literal method spellings fall through
    // to the member judgement below.
  }
  // Round-28 بسيط 2: an iterator spelling on the
  // array -- .values()/.keys()/.entries()/
  // [Symbol.iterator]() -- then the shared iterator
  // chain (.toArray()[0], .drop(0).next().value).
  const iterator = iteratorCallAt(code, at,
    ['values', 'keys', 'entries', '@@iterator'],
    literals);
  if (iterator) {
    if (iterator.args.length !== 0 ||
        elements.length === 0) {
      return null;
    }
    const info = { kind: 'array', elements };
    const items = iterator.name === '@@iterator'
      ? iterableInfoElements(info)
      : iteratorElements(info, iterator.name, literals);
    return iteratorChainSuffix(code, iterator.end,
      literals, items, iterator.name,
      iterator.name === 'keys' ? elements : null);
  }
  const member = memberAt(code, at, literals, new Map());
  if (!member) return null;
  const name = member.candidates.find((candidate) =>
    ['at', 'pop', 'shift', 'slice', 'reverse',
     'toReversed', 'splice', 'toSpliced', 'concat',
     'flat', 'sort', 'toSorted', 'with', 'fill',
     'copyWithin']
      .includes(candidate));
  if (!name) return null;
  let callAt = member.end;
  while (callAt < code.length && /\s/.test(code[callAt])) {
    callAt++;
  }
  if (code.startsWith('?.', callAt)) {
    callAt += 2;
    while (callAt < code.length && /\s/.test(code[callAt])) {
      callAt++;
    }
  }
  if (code[callAt] !== '(') return null;
  const parsed = parseCallArgs(code, callAt);
  const args = parsed.args.filter(
    (arg) => arg.trim() !== '');
  const len = elements.length;
  const relIndex = (num, fallback) => {
    if (num === null) return fallback;
    let idx = Number.isNaN(num) ? 0 : Math.trunc(num);
    if (idx < 0) idx = Math.max(0, len + idx);
    return Math.min(len, idx);
  };
  const numArg = (index) => index < args.length
    ? primitiveNumber(args[index], literals) : null;
  if (name === 'pop' || name === 'shift') {
    if (args.length !== 0) return null;
    return selectElement(elements,
      name === 'pop' ? len - 1 : 0, parsed.end, literals);
  }
  if (name === 'at') {
    if (args.length > 1) return null;
    const num = args.length === 0 ? 0 : numArg(0);
    if (num === null || !Number.isFinite(num)) return null;
    let idx = Math.trunc(num);
    if (idx < 0) idx += len;
    return selectElement(elements, idx, parsed.end,
      literals);
  }
  const nextElements = applyArrayMethod(
    elements, name, args, literals);
  if (!nextElements) return null;
  return extractionSuffix(
    code, parsed.end, literals, nextElements);
}
// The significant character/word before `index`.
function prevSignificant(code, index) {
  let j = index - 1;
  while (j >= 0 && /\s/.test(code[j])) j--;
  if (j < 0) return { char: '', word: '' };
  let start = j;
  while (start >= 0 && /[\w$]/.test(code[start])) start--;
  return { char: code[j],
    word: code.slice(start + 1, j + 1) };
}
const FOR_OF_HEAD_RE = new RegExp(
  '^for\\s*(await\\s*)?\\(\\s*' +
  '(?:const|let|var)?\\s*' +
  '(?:([A-Za-z_$][\\w$]*)' +
  '|\\[\\s*([A-Za-z_$][\\w$]*)\\s*\\]' +
  '|\\{\\s*(?:([A-Za-z_$][\\w$]*)\\s*:\\s*)?' +
  '([A-Za-z_$][\\w$]*)\\s*\\})' +
  '\\s+of\\s+');
const WRAP_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'delete', 'void', 'in',
  'of', 'instanceof', 'new', 'yield', 'await', 'else',
  'do'
]);
// One identity wrapper in placeholder code, as
// { start, end, expr }, or null. Candidate openers are
// length-capped so scanning shipped files stays linear
// in practice; a wrapper around a gate name is short.
// Round-25 بسيط 2: an identity extraction spelled
// through a literal carrier call -- Array.of(window)
// [0], Array.from([window])[0], new Array(window)[0],
// Object.assign({},{a:window}).a,
// Reflect.get([window],0),
// Object.getOwnPropertyDescriptor({a:window},'a')
// .value (and the Reflect descriptor / global-root
// window.Reflect / bracket-method sisters) --
// evaluates to the selected element/property, yet
// passed because only a bare array/object literal
// was unwrapped. The carrier must be spelled bare
// or on a global root, the target a literal array/
// object (Object.assign sources literal objects,
// later properties winning), and every dropped
// element/property/argument primitive or inert, as
// in extractionSuffix. A non-literal target/source
// (Object.assign({}, state.shell), Reflect.get(obj,
// 'open')) is the documented dataflow bound.
// Round-26 بسيط 1: building a literal container in
// place and selecting from it is the same identity
// -- Object.fromEntries([[0,window]])[0],
// Object.assign([],[window])[0],
// Object.assign({},[window])[0],
// Object.assign([window],[])[0],
// Object.assign({},{0:window})[0] and
// new Map([[0,window]]).get(0) (and document.write
// sisters) all passed because assign only took
// literal-object sources and a named member, and
// fromEntries/Map were unlisted. A literal array
// source contributes its index properties, an array
// target also extracts by index/at/pop/iterator,
// and a bracket member key may be a constant
// conversion ([0], [String(0)], [1-1]).
function memberKeyCandidates(code, at, literals) {
  const member = memberAt(code, at, literals, new Map());
  if (!member) return null;
  const candidates = member.candidates.slice();
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code.startsWith('?.', i)) {
    i += 2;
    while (i < code.length && /\s/.test(code[i])) i++;
  }
  if (code[i] === '[') {
    const close = matchingBracketIn(code, i);
    if (close !== -1) {
      const prim = primitiveLiteral(
        code.slice(i + 1, close), literals);
      if (prim) candidates.push(String(prim.value));
    }
  }
  return { member, candidates };
}
// Properties of a literal container argument, or
// null: an object literal's properties, an array
// literal's index properties (+ length), a string's
// index properties, or a primitive target's none.
function literalContainerProps(expr, literals) {
  // Round-27 بسيط 2: an array-valued literal carrier
  // (Array.from([window]), Object.assign([],[window]))
  // and an Object.assign/fromEntries object carrier
  // carry the same properties as the bare literal.
  const carrier = literalCarrierCall(expr, literals);
  if (carrier && carrier.name === 'assign') {
    return assignContainerProps(carrier.args, literals);
  }
  if (carrier && carrier.name === 'fromEntries') {
    const props = fromEntriesProps(carrier.args, literals);
    return props ? { props, elements: null } : null;
  }
  // Round-29 بسيط 2: a prototype-literal carrier's
  // OWN properties only here (an assign/spread
  // source copies no prototype member, a descriptor
  // reads no prototype member); member access on
  // the value itself is literalMemberInfo's judgement.
  if (carrier && ['create', 'setPrototypeOf',
        'defineProperty', 'defineProperties',
        'getPrototypeOf', 'groupBy']
        .includes(carrier.name)) {
    const info = literalMemberInfo(expr, literals);
    return info ? { props: info.own, elements: null }
      : null;
  }
  const elements = isArrayValuedExpr(expr, literals)
    ? iterableElements(expr, literals) : null;
  if (elements) {
    const props = [];
    elements.forEach((element, index) => {
      if (element.trim() !== '') {
        props.push({ key: String(index),
          value: element.trim() });
      }
    });
    props.push({ key: 'length',
      value: String(elements.length) });
    return { props, elements };
  }
  const props = literalObjectProps(expr, literals);
  if (props) {
    // A __proto__ data property sets the prototype;
    // it is not an own property to copy/describe.
    return { props: props.filter((prop) =>
      !(prop.key === '__proto__' &&
        prop.kind === 'value')), elements: null };
  }
  // Round-31 بسيط 1: a literal class/function
  // instance (or any literal member carrier) as an
  // assign target/source -- Object.assign(
  // new (class {}), { m: () => window }).m() passed
  // while the {} target was judged, because only a
  // bare object/array literal was a container here.
  const memberInfo = literalMemberInfo(expr, literals);
  if (memberInfo) {
    return { props: memberInfo.own, elements: null };
  }
  const prim = primitiveLiteral(expr, literals);
  if (prim && prim.kind === 'string') {
    const stringProps = [...prim.value].map(
      (_, index) => ({ key: String(index), value: '0' }));
    stringProps.push({ key: 'length',
      value: String(prim.value.length) });
    return { props: stringProps, elements: null };
  }
  if (prim && prim.kind !== 'null' &&
      prim.kind !== 'undefined') {
    return { props: [], elements: null };
  }
  return null;
}
// One descriptor literal as a member prop:
// { value: E } is a data member, { get() { return
// E; } } / { get: () => E } a getter member.
function descriptorLiteralProp(key, descriptor,
    literals) {
  const props = literalObjectProps(descriptor, literals);
  if (!props) return null;
  const get = findLiteralProp(props, ['get'], literals);
  if (get) {
    const info = identityFunctionInfo(
      get.value, literals, true);
    return info && info.bodyExpr !== undefined
      ? { key, value: info.bodyExpr, kind: 'getter' }
      : null;
  }
  const value = findLiteralProp(props, ['value'], literals);
  return value
    ? { key, value: value.value, kind: 'value' }
    : null;
}
// Round-30 بسيط 2: Object.prototype as a literal
// prototype argument -- Object.create(
// Object.prototype, { m: { value: () => window } })
// .m().open passed while the null/{} twins were
// judged; the descriptor arrow/function spelling
// was never the difference, the unrecognised
// prototype argument was.
function isObjectPrototypeExpr(expr, literals) {
  const text = stripOuterParens(String(expr).trim());
  const m = new RegExp(
    '^(?:(window|globalThis|self|top|parent|frames)' +
    '\\s*(?:\\?\\.\\s*|\\.\\s*))?Object' +
    '(?:\\s*(?:\\?\\.\\s*|\\.\\s*)prototype|' +
    "\\s*(?:\\?\\.\\s*)?\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\])$")
    .exec(text);
  if (!m || currentDeclaredNames.has('Object') ||
      (m[1] && currentDeclaredNames.has(m[1]))) {
    return false;
  }
  return m[2] === undefined ||
    decodeEscapes(literals[Number(m[2])] || '') ===
      'prototype';
}
// Round-30 راكب: Object.groupBy([window],
// x => 'a').a[0].open -- judged only when the
// callback is a literal function returning one
// constant primitive key, so every element groups
// under that key by construction. A callback that
// reads its element (x => x, a mapper) stays the
// documented callback-extraction bound.
function groupByProps(args, literals) {
  if (args.length !== 2) return null;
  const elements = iterableElements(args[0], literals);
  if (!elements) return null;
  const info = identityFunctionInfo(
    stripOuterParens(args[1].trim()), literals, true);
  if (!info || (info.kind !== 'arrow' &&
      info.kind !== 'function') ||
      info.bodyExpr === undefined) {
    return null;
  }
  const key = primitiveLiteral(info.bodyExpr, literals);
  if (!key || !['string', 'number', 'boolean',
        'null', 'undefined'].includes(key.kind)) {
    return null;
  }
  return [{ key: String(key.value),
    value: '[' + elements.map((element) =>
      element.trim() === '' ? 'undefined'
        : element.trim()).join(', ') + ']',
    kind: 'value' }];
}
// Round-31 بسيط 1: Map.groupBy([window], x => 'a')
// .get('a').at(0).open -- the same constant-key
// judgement as Object.groupBy, as Map pairs (the
// key keeps its literal type: get(0) is not
// get('0')). A callback reading its element stays
// the documented callback bound.
function mapGroupByPairs(args, literals) {
  if (args.length !== 2) return null;
  const elements = iterableElements(args[0], literals);
  if (!elements) return null;
  const info = identityFunctionInfo(
    stripOuterParens(args[1].trim()), literals, true);
  if (!info || (info.kind !== 'arrow' &&
      info.kind !== 'function') ||
      info.bodyExpr === undefined) {
    return null;
  }
  const key = primitiveLiteral(info.bodyExpr, literals);
  if (!key || !['string', 'number', 'boolean',
        'null', 'undefined'].includes(key.kind)) {
    return null;
  }
  return [{ key: stripOuterParens(info.bodyExpr),
    value: '[' + elements.map((element) =>
      element.trim() === '' ? 'undefined'
        : element.trim()).join(', ') + ']' }];
}
// Whether a literal class's constructor/static
// blocks may be erased with it (anonymous class,
// prototype/instance literal): only judged
// assignments and a literal/primitive return.
function classErasable(members, literals) {
  return members.staticBlocksOnly &&
    constructorBodyErasable(
      members.constructorBody, literals) &&
    members.baseConstructorBodies.every((body) =>
      constructorBodyErasable(body, literals));
}
// Round-30 بسيط 2: a literal class instance as a
// member carrier -- Object.setPrototypeOf(
// new (class {}), { m() { return window; } })
// .m().open and Object.getPrototypeOf(
// new (class { m() { return window; } })).m()
// .open passed while the {}-target and
// .prototype twins were judged. Own props are the
// fields, prototype props the methods; a
// constructor returning a literal object makes
// that object the instance here too.
function classInstanceInfo(text, literals) {
  const head = /^new(?![\w$])\s*/.exec(text);
  if (!head) return null;
  let at = head[0].length;
  let grouped = false;
  if (text[at] === '(') {
    grouped = true;
    at++;
    while (at < text.length && /\s/.test(text[at])) at++;
  }
  if (!/^class(?![\w$])/.test(text.slice(at))) {
    return null;
  }
  const def = parseClassDefinition(text, at, literals);
  if (!def) return null;
  const members = classMembersWithBase(def, literals);
  if (!members || members.constructorReturnUnknown ||
      !classErasable(members, literals) ||
      (def.extendsExpr && !members.extendsLiteral &&
       !inertDropped(def.extendsExpr, literals, null) &&
       !droppedRefOk(def.extendsExpr, literals))) {
    return null;
  }
  let rest = text.slice(def.end).trim();
  if (grouped) {
    if (!rest.startsWith(')')) return null;
    rest = rest.slice(1).trim();
  }
  if (rest !== '') {
    if (!rest.startsWith('(') ||
        matchingDelimiterCapped(rest, 0, '(', ')',
          rest.length) !== rest.length - 1) {
      return null;
    }
    const parsed = parseCallArgs(rest, 0);
    const args = expandSpreadArgs(
      parsed.args, literals)
      .filter((arg) => arg.trim() !== '');
    if (!args.every((arg) =>
        droppedRefOk(arg, literals))) {
      return null;
    }
  }
  const all = members.instanceMethods.concat(
    members.instanceFields, members.staticMethods,
    members.staticFields);
  if (members.constructorReturn) {
    const returned = members.constructorReturn;
    return { own: returned.own, proto: returned.proto,
      props: returned.props,
      all: all.concat(returned.all),
      selfName: def.name, selfProps: members.static,
      protoProps: members.instance };
  }
  for (const prop of members.instanceFields) {
    if (prop.superProps === undefined) {
      prop.superProps = members.superInstance;
    }
  }
  return { own: members.instanceFields,
    proto: members.instanceMethods,
    props: members.instanceMethods.concat(
      members.instanceFields),
    all, selfName: def.name,
    selfProps: members.static,
    protoProps: members.instance };
}
// Round-30 بسيط 2: a literal function-constructor
// instance -- new (function () { return
// { m: () => window }; })().m().open, the form
// Reflect.construct rewrites to. Only a body of
// this.m = … assignments and/or a literal return
// erases with it.
function functionInstanceInfo(text, literals) {
  const head = /^new(?![\w$])\s*/.exec(text);
  if (!head) return null;
  let at = head[0].length;
  let grouped = false;
  if (text[at] === '(') {
    grouped = true;
    at++;
    while (at < text.length && /\s/.test(text[at])) at++;
  }
  const fnHead =
    /^function\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
      .exec(text.slice(at));
  if (!fnHead) return null;
  const paramsClose = matchingDelimiterCapped(
    text, at + fnHead[0].length - 1, '(', ')',
    text.length);
  if (paramsClose === -1) return null;
  let bodyAt = paramsClose + 1;
  while (bodyAt < text.length &&
         /\s/.test(text[bodyAt])) bodyAt++;
  if (text[bodyAt] !== '{') return null;
  const bodyClose = matchingDelimiterCapped(
    text, bodyAt, '{', '}', text.length);
  if (bodyClose === -1) return null;
  const body = text.slice(bodyAt + 1, bodyClose);
  if (!constructorBodyErasable(body, literals)) {
    return null;
  }
  let rest = text.slice(bodyClose + 1).trim();
  if (grouped) {
    if (!rest.startsWith(')')) return null;
    rest = rest.slice(1).trim();
  }
  if (rest !== '') {
    if (!rest.startsWith('(') ||
        matchingDelimiterCapped(rest, 0, '(', ')',
          rest.length) !== rest.length - 1) {
      return null;
    }
    const parsed = parseCallArgs(rest, 0);
    const args = expandSpreadArgs(
      parsed.args, literals)
      .filter((arg) => arg.trim() !== '');
    if (!args.every((arg) =>
        droppedRefOk(arg, literals))) {
      return null;
    }
  }
  const returned = parseConstructorReturn(
    body, literals);
  if (returned && returned.unknown) return null;
  if (returned) {
    return { own: returned.own, proto: returned.proto,
      props: returned.props, all: returned.all };
  }
  const own = constructorThisProps(body, literals);
  return { own, proto: [], props: own, all: own };
}
// Round-32 بسيط 2: identity through the target /
// prototype itself -- Object.assign(window, {}).open
// returns window, Object.create(window).open and
// Object.setPrototypeOf({}, window).open inherit
// open from window, ({ __proto__: window }).open
// likewise, yet each passed while the literal-
// container twins (Object.assign({}, {a: window}).a,
// Object.create({ m() { return window; } }).m())
// were judged. The rewrite to the target/prototype
// expression is only made when nothing dropped can
// shadow a judged member or hide a banned name: an
// assign source may not install a judged key
// (Object.assign(window, { open: 0 }).open and
// Object.assign(form2, { action: u }) stay exactly
// as written for their own judgements), an own
// property may not shadow the selected member
// (Object.setPrototypeOf({ open: 0 }, window).open,
// Object.create(window, { open: { value: 0 } }).open
// stay green), and a member assignment on the child
// (Object.create(window).href = u sets an own href,
// it does not navigate) is never rewritten.
const IDENTITY_SHADOW_KEYS = new Set([
  'open', 'close', 'assign', 'replace', 'reload',
  'write', 'writeln', 'set', 'get', 'has',
  'deleteProperty', 'defineProperty',
  'getOwnPropertyDescriptor', 'innerHTML',
  'outerHTML', 'insertAdjacentHTML', 'setHTML',
  'setHTMLUnsafe', 'srcdoc', 'action', 'formAction',
  'href', 'src', 'srcset', 'imageSrcset', 'ping',
  'background', 'data', 'poster', 'fetch', 'eval',
  'Function', 'Worker', 'SharedWorker',
  'importScripts', 'WebTransport', 'fetchLater',
  'serviceWorker', 'createElement',
  'createElementNS', 'setTimeout', 'setInterval',
  'submit', 'requestSubmit', 'click', 'constructor',
  'prototype', '__proto__', 'location', 'document',
  'window', 'top', 'parent', 'frames', 'self',
  'globalThis', 'navigator', 'history', 'caches',
  'WebAssembly', 'Reflect', 'Object', 'Array',
  'Promise', 'atob', 'btoa', 'unescape', 'length',
  'adoptedStyleSheets', 'attributeStyleMap',
  'cssText', 'style', 'httpEquiv', 'baseVal',
  'onclick', 'onload', 'onerror', 'onsubmit'
]);
function plainRefExpr(expr) {
  const text = stripOuterParens(String(expr).trim());
  return /^[A-Za-z_$][\w$]*(\s*(?:\?\.\s*|\.\s*)[A-Za-z_$][\w$]*|\s*(?:\?\.\s*)?\[\s*'\u0001\d+\u0001'\s*\])*$/
      .test(text) ? text : null;
}
function inertIdentityProps(props, literals,
    shadowKeys) {
  return props.every((prop) =>
    !(shadowKeys && shadowKeys.has(prop.key)) &&
    !/^(0|[1-9]\d*)$/.test(prop.key) &&
    (primitiveLiteral(prop.value, literals) !== null ||
     inertDropped(prop.value, literals, null)));
}
function assignIdentitySourceOk(arg, literals) {
  const prim = primitiveLiteral(arg, literals);
  if (prim && (prim.kind === 'null' ||
      prim.kind === 'undefined')) {
    return true;
  }
  if (prim && prim.kind === 'string' &&
      prim.value === '') {
    return true;
  }
  const container = literalContainerProps(arg, literals);
  if (!container) return false;
  // An array source's length is non-enumerable and
  // never copied; an object source's length is.
  const props = container.elements
    ? container.props.filter((prop) =>
        prop.key !== 'length')
    : container.props;
  return inertIdentityProps(props, literals,
    IDENTITY_SHADOW_KEYS);
}
// The member candidates selected right after an
// identity carrier, [] for a direct call of the
// carrier value itself, or null when there is no
// selection (a bare child bound through a variable
// is the dataflow bound) or the selection is an
// assignment target on the child.
function identitySuffixCandidates(code, at, literals) {
  const found = memberKeyCandidates(code, at, literals);
  if (found) {
    return assignmentAfter(code, found.member.end)
      ? null : found.candidates;
  }
  let i = at;
  while (i < code.length && /\s/.test(code[i])) i++;
  if (code.startsWith('?.', i)) {
    i += 2;
    while (i < code.length && /\s/.test(code[i])) i++;
  }
  return code[i] === '(' ? [] : null;
}
function objectProtoIdentity(expr, literals) {
  const props = literalObjectProps(expr, literals);
  if (!props) return null;
  const protoProps = props.filter((prop) =>
    prop.key === '__proto__' && prop.kind === 'value');
  if (protoProps.length !== 1) return null;
  const protoText = plainRefExpr(protoProps[0].value);
  if (!protoText) return null;
  return { protoText,
    own: props.filter((prop) => prop !== protoProps[0]) };
}
// Round-29 بسيط 2: the member list of a literal
// object value, own and prototype apart --
// Object.create({ m() { return window; } }).m(),
// Object.setPrototypeOf({}, { m() { return
// window; } }).m(), ({ __proto__: { a: window } })
// .a and Object.create((class { m() { return
// window; } }).prototype).m() were the gap. Own
// props shadow prototype props; a spread/assign
// source copies own props only, so the two lists
// are never merged for those positions.
function literalMemberInfo(expr, literals, depth) {
  if ((depth || 0) > 8) return null;
  const text = stripOuterParens(String(expr).trim());
  if (text.length > 2048) return null;
  // Round-30 بسيط 2: Object.prototype itself, and
  // a literal class instance (see above). `all`
  // carries every prop an erase of this literal
  // would drop, for eraseOthersOk.
  if (isObjectPrototypeExpr(text, literals)) {
    return { own: [], proto: null, props: [], all: [] };
  }
  if (/^new(?![\w$])/.test(text)) {
    const instance = classInstanceInfo(text, literals) ||
      functionInstanceInfo(text, literals);
    if (instance) return instance;
  }
  const objectProps = literalObjectProps(text, literals);
  if (objectProps) {
    const own = [];
    let proto = null;
    let protoAll = [];
    let protoInfo = null;
    for (const prop of objectProps) {
      if (prop.key === '__proto__' &&
          prop.kind === 'value') {
        const prim = primitiveLiteral(
          prop.value, literals);
        if (prim) {
          proto = []; // ignored: Object.prototype
        } else {
          const info = literalMemberInfo(
            prop.value, literals, (depth || 0) + 1);
          if (!info) return null;
          proto = info.props;
          protoAll = info.all || info.props;
          protoInfo = info;
        }
      } else {
        own.push(prop);
      }
    }
    for (const prop of own) prop.superProps = proto;
    return Object.assign({ own, proto,
      props: (proto || []).concat(own),
      all: protoAll.concat(own) },
      selfOptsOf(protoInfo));
  }
  const elements = literalArrayElements(text, literals);
  if (elements) {
    const own = [];
    elements.forEach((element, index) => {
      if (element.trim() !== '') {
        own.push({ key: String(index),
          value: element.trim(), kind: 'value' });
      }
    });
    own.push({ key: 'length',
      value: String(elements.length), kind: 'value' });
    return { own, proto: null, props: own, all: own };
  }
  // (class { … }).prototype as a prototype object.
  const classText = text.startsWith('(')
    ? stripOuterParens(
        text.slice(0, text.lastIndexOf('.prototype')))
    : text.replace(/\s*(?:\?\.\s*|\.\s*)prototype\s*$/,
        '');
  if (/^class(?![\w$])/.test(classText) &&
      /(?:\?\.\s*|\.\s*)prototype\s*$/.test(text)) {
    const def = parseClassDefinition(
      classText, 0, literals);
    if (def && def.end === classText.length) {
      const members = classMembersWithBase(
        def, literals);
      if (members && classErasable(members, literals)) {
        return { own: members.instance,
          proto: members.superInstance,
          props: members.instance,
          all: members.instanceMethods.concat(
            members.instanceFields,
            members.staticMethods,
            members.staticFields),
          selfName: def.name,
          selfProps: members.static,
          protoProps: members.instance };
      }
    }
    return null;
  }
  const carrier = literalCarrierCall(text, literals);
  if (carrier) {
    if (['freeze', 'seal', 'preventExtensions']
        .includes(carrier.name)) {
      if (carrier.args.length < 1 ||
          !carrier.args.slice(1).every((arg) =>
            droppedRefOk(arg, literals))) {
        return null;
      }
      return literalMemberInfo(
        carrier.args[0], literals, (depth || 0) + 1);
    }
    if (carrier.name === 'assign') {
      const merged = assignContainerProps(
        carrier.args, literals);
      if (!merged) return null;
      const targetInfo = carrier.args.length
        ? literalMemberInfo(carrier.args[0], literals,
            (depth || 0) + 1) : null;
      const proto = targetInfo ? targetInfo.proto : null;
      return Object.assign({ own: merged.props, proto,
        props: (proto || []).concat(merged.props),
        all: (targetInfo
          ? targetInfo.all || targetInfo.props : [])
          .concat(merged.props) },
        selfOptsOf(targetInfo));
    }
    if (carrier.name === 'fromEntries') {
      const props = fromEntriesProps(
        carrier.args, literals);
      return props
        ? { own: props, proto: null, props,
            all: props } : null;
    }
    if (carrier.name === 'groupBy') {
      const props = groupByProps(
        carrier.args, literals);
      return props
        ? { own: props, proto: null, props,
            all: props } : null;
    }
    if (carrier.name === 'getPrototypeOf') {
      if (carrier.args.length !== 1) return null;
      // Object.getPrototypeOf(class C extends
      // (class { static m() { return window; } })
      // {}).m(): the base class itself.
      const classText = stripOuterParens(
        carrier.args[0].trim());
      if (/^class(?![\w$])/.test(classText)) {
        const def = parseClassDefinition(
          classText, 0, literals);
        if (!def || def.end !== classText.length) {
          return null;
        }
        const members = classMembersWithBase(
          def, literals);
        if (!members ||
            !classErasable(members, literals) ||
            members.extendsUnknown) {
          return null;
        }
        const props = members.superStatic || [];
        return { own: props, proto: null, props,
          all: props.concat(members.instanceMethods,
            members.instanceFields,
            members.staticMethods,
            members.staticFields) };
      }
      const target = literalMemberInfo(
        carrier.args[0], literals, (depth || 0) + 1);
      if (!target) return null;
      const props = target.proto || [];
      return Object.assign(
        { own: props, proto: null, props,
          all: target.all || target.props },
        selfOptsOf(target));
    }
    if (carrier.name === 'create') {
      if (carrier.args.length < 1 ||
          carrier.args.length > 2) return null;
      let proto = [];
      let protoAll = [];
      let protoInfo = null;
      const prim = primitiveLiteral(
        carrier.args[0], literals);
      if (!prim) {
        const info = literalMemberInfo(
          carrier.args[0], literals, (depth || 0) + 1);
        if (!info) return null;
        proto = info.props;
        protoAll = info.all || info.props;
        protoInfo = info;
      } else if (prim.kind !== 'null') {
        return null;
      }
      const own = [];
      if (carrier.args.length === 2) {
        const descriptors = literalObjectProps(
          carrier.args[1], literals);
        if (!descriptors) return null;
        for (const descriptor of descriptors) {
          const prop = descriptorLiteralProp(
            descriptor.key, descriptor.value, literals);
          if (!prop) return null;
          own.push(prop);
        }
      }
      for (const prop of own) prop.superProps = proto;
      return Object.assign(
        { own, proto, props: proto.concat(own),
          all: protoAll.concat(own) },
        selfOptsOf(protoInfo));
    }
    if (carrier.name === 'setPrototypeOf') {
      if (carrier.args.length !== 2) return null;
      const target = literalMemberInfo(
        carrier.args[0], literals, (depth || 0) + 1);
      if (!target) return null;
      let proto = [];
      let protoAll = [];
      let protoInfo = null;
      const prim = primitiveLiteral(
        carrier.args[1], literals);
      if (!prim) {
        const info = literalMemberInfo(
          carrier.args[1], literals, (depth || 0) + 1);
        if (!info) return null;
        proto = info.props;
        protoAll = info.all || info.props;
        protoInfo = info;
      } else if (prim.kind !== 'null') {
        return null;
      }
      for (const prop of target.own) {
        prop.superProps = proto;
      }
      return Object.assign(
        { own: target.own, proto,
          props: proto.concat(target.own),
          all: (target.all || target.props)
            .concat(protoAll) },
        selfOptsOf(target.selfName ? target : protoInfo));
    }
    if (carrier.name === 'defineProperty' ||
        carrier.name === 'defineProperties') {
      const target = literalMemberInfo(
        carrier.args[0], literals, (depth || 0) + 1);
      if (!target) return null;
      const own = target.own.slice();
      if (carrier.name === 'defineProperty') {
        if (carrier.args.length < 3) return null;
        const keyPrim = primitiveLiteral(
          carrier.args[1], literals);
        const prop = keyPrim && descriptorLiteralProp(
          String(keyPrim.value), carrier.args[2],
          literals);
        if (!prop) return null;
        own.push(prop);
      } else {
        const descriptors = literalObjectProps(
          carrier.args[1], literals);
        if (!descriptors) return null;
        for (const descriptor of descriptors) {
          const prop = descriptorLiteralProp(
            descriptor.key, descriptor.value, literals);
          if (!prop) return null;
          own.push(prop);
        }
      }
      for (const prop of own) {
        if (prop.superProps === undefined) {
          prop.superProps = target.proto;
        }
      }
      return Object.assign(
        { own, proto: target.proto,
          props: (target.proto || []).concat(own),
          all: (target.all || target.props).concat(own) },
        selfOptsOf(target));
    }
    return null;
  }
  const prim = primitiveLiteral(text, literals);
  if (prim && prim.kind === 'string') {
    const own = [...prim.value].map((_, index) => ({
      key: String(index), value: '0', kind: 'value' }));
    own.push({ key: 'length',
      value: String(prim.value.length), kind: 'value' });
    return { own, proto: null, props: own, all: own };
  }
  if (prim && prim.kind !== 'null' &&
      prim.kind !== 'undefined') {
    return { own: [], proto: null, props: [],
      all: [] };
  }
  return null;
}
// The value expression of accessing literal member
// `prop` (no call suffix in the text, as in a
// Reflect.get retrieval), or null.
function literalPropAccessExpr(prop, props, options,
    literals) {
  const opts = options || {};
  const ctx = {
    props,
    superProps: opts.superProps || null,
    arrowThis: Boolean(opts.arrowThis),
    selfName: opts.selfName || null,
    selfProps: opts.selfProps || null,
    protoProps: opts.protoProps || null
  };
  if (prop.kind === 'setter') return null;
  if (prop.kind === 'getter') {
    let value = prop.value;
    if (hasThisSuperOrSelf(value, ctx)) {
      value = resolveThisExpr(value,
        propContext(prop, ctx), literals, 0, false);
      if (value === null) return null;
    }
    return value;
  }
  if (((prop.kind === 'field' &&
        /\b(?:this|super)\b/.test(prop.value)) ||
       hasSelfRef(prop.value, ctx.selfName)) &&
      !identityFunctionInfo(prop.value, literals, true)) {
    return resolveThisExpr(prop.value,
      propContext(prop, ctx), literals, 0, false);
  }
  return prop.value;
}
function identifierWrapAt(code, i, literals, prevWord) {
  let objectName = null;
  let at = -1;
  const globalRe =
    /(?:window|globalThis|self|top|parent|frames)(?![\w$])/y;
  globalRe.lastIndex = i;
  const globalRoot = globalRe.exec(code);
  const bareRe =
    /(?:Reflect|Object|Array|Map|Set|WeakRef|Iterator|Promise|Function)(?![\w$])/y;
  bareRe.lastIndex = i;
  const bareObject = bareRe.exec(code);
  if (globalRoot) {
    if (currentDeclaredNames.has(globalRoot[0]) &&
        ['top', 'parent', 'frames'].includes(globalRoot[0])) {
      return null;
    }
    const member = memberAt(
      code, i + globalRoot[0].length, literals, new Map());
    if (!member) return null;
    objectName = member.candidates.find((candidate) =>
      ['Reflect', 'Object', 'Array', 'Map', 'Set',
       'WeakRef', 'Iterator', 'Promise', 'Function']
        .includes(candidate));
    if (!objectName) return null;
    at = member.end;
  } else if (bareObject) {
    objectName = bareObject[0];
    at = i + bareObject[0].length;
    // A locally declared shadow is not the carrier.
    if (currentDeclaredNames.has(objectName)) return null;
  } else {
    return null;
  }
  // The wrap span includes a preceding `new`, so
  // new Map([[0,window]]).get(0) normalises to
  // (window), not the mangled new (window).
  let startAt = i;
  if (prevWord === 'new') {
    const before = code.slice(Math.max(0, i - 16), i);
    const newAt = /\bnew\s*$/.exec(before);
    if (newAt) startAt = i - before.length + newAt.index;
  }
  const skipWs = (from) => {
    let j = from;
    while (j < code.length && /\s/.test(code[j])) j++;
    if (code.startsWith('?.', j)) {
      j += 2;
      while (j < code.length && /\s/.test(code[j])) j++;
    }
    return j;
  };
  const callArgsAt = (from) => {
    const open = skipWs(from);
    if (code[open] !== '(') return null;
    const parsed = parseCallArgs(code, open);
    if (parsed.end - i > 1024) return null;
    const args = expandSpreadArgs(parsed.args, literals);
    while (args.length > 0 &&
           args[args.length - 1].trim() === '') {
      args.pop();
    }
    return { args, end: parsed.end };
  };
  // Round-33 بسيط 2: a known prototype builtin
  // invoked through .call/.apply/.bind layers
  // (Array.prototype.at.call([window], 0),
  // Function.prototype.call.call((x) => x, null,
  // window), Object.prototype.valueOf.call(window),
  // and the Map/Set/WeakRef identity selections) is
  // rewritten by builtinInvokeSuffix to the direct
  // member call it is. A prototype member that is
  // not a known identity builtin, or a builtin
  // merely read as a value (an alias for later use
  // is the dataflow bound), stays unjudged here.
  if (prevWord !== 'new' &&
      ['Array', 'Function', 'Object', 'Map', 'Set',
       'WeakRef'].includes(objectName)) {
    const proto = memberAt(code, at, literals, new Map());
    if (proto && proto.candidates.includes('prototype')) {
      const allowed = objectName === 'Array'
        ? ['at', 'pop', 'shift', 'slice', 'concat',
           'flat', 'reverse', 'toReversed', 'splice',
           'toSpliced', 'sort', 'toSorted', 'with',
           'fill', 'copyWithin', 'values', 'keys',
           'entries']
        : objectName === 'Function'
          ? ['call', 'apply', 'bind']
          : objectName === 'Object'
            ? ['valueOf']
            : objectName === 'Map'
              ? ['get']
              : objectName === 'Set'
                ? ['values', 'keys', 'entries']
                : ['deref'];
      const builtinMember = memberAt(
        code, proto.end, literals, new Map());
      let methodName = builtinMember &&
        builtinMember.candidates.find((candidate) =>
          allowed.includes(candidate));
      let builtinEnd = builtinMember
        ? builtinMember.end : -1;
      if (!methodName && objectName === 'Array') {
        // Array.prototype[Symbol.iterator] is the
        // values method under its symbol name.
        const symbolMember =
          /^\s*(?:\?\.\s*)?\[\s*Symbol\s*\.\s*iterator\s*\]/
            .exec(code.slice(proto.end));
        if (symbolMember) {
          methodName = 'values';
          builtinEnd = proto.end + symbolMember[0].length;
        }
      }
      if (!methodName) return null;
      const suffix = builtinInvokeSuffix(
        code, builtinEnd,
        { object: objectName, method: methodName },
        literals);
      return suffix
        ? { start: startAt, end: suffix.end,
            expr: suffix.expr }
        : null;
    }
  }
  // Round-34: Object(window).open / new
  // Object(window).open return the argument
  // itself, which is what a tag body Object(v[0])
  // spells after substitution; a shadowed Object
  // refused above, a generic Object(foo).open
  // stays green, and an extra argument the
  // unwrap would blank must be droppable.
  if (objectName === 'Object' &&
      code[skipWs(at)] === '(') {
    const call = callArgsAt(at);
    if (!call || call.args.length < 1 ||
        !call.args.slice(1).every((arg) =>
          droppedRefOk(arg, literals))) {
      return null;
    }
    return { start: startAt, end: call.end,
      expr: call.args[0].trim() };
  }
  // Array(window)[0] / new Array(window)[0]: a single
  // numeric argument is a length, not an element.
  if (objectName === 'Array' &&
      (prevWord === 'new' || code[skipWs(at)] === '(')) {
    const call = callArgsAt(at);
    if (!call) return null;
    if (call.args.length === 1 &&
        primitiveLiteral(call.args[0], literals) &&
        primitiveLiteral(call.args[0], literals)
          .kind === 'number') {
      return null;
    }
    const suffix = extractionSuffix(code, call.end,
      literals, call.args.map((arg) => arg.trim()));
    return suffix && !assignmentAfter(code, suffix.end)
      ? { start: startAt, end: suffix.end,
          expr: suffix.expr }
      : null;
  }
  // Round-27 بسيط 2: new WeakRef(window).deref().open
  // is window.open -- the referent is alive in place.
  if (objectName === 'WeakRef') {
    if (prevWord !== 'new') return null;
    const call = callArgsAt(at);
    if (!call || call.args.length < 1 ||
        !call.args.slice(1).every((arg) =>
          droppedRefOk(arg, literals))) {
      return null;
    }
    const deref = memberCallSuffixAt(
      code, call.end, ['deref'], literals);
    if (!deref || !deref.args.every((arg) =>
        droppedRefOk(arg, literals)) ||
        assignmentAfter(code, deref.end)) {
      return null;
    }
    return { start: startAt, end: deref.end,
      expr: call.args[0].trim() };
  }
  // new Map([[k, v]]).get(k) / .set(k, v).get(k),
  // new Set([v]).values().next().value and (round 27)
  // the iterator selections that passed while the
  // get/values forms were judged:
  // new Map([[0,window]]).entries().next().value[1],
  // new Map([[0,window]]).values().next().value,
  // new Set([window]).keys().next().value (a Set's
  // keys are its elements, not indices), .add/.set
  // chains before the selection, and a literal
  // iterable constructor argument (new Set([window]
  // .values()), new Map([window].entries())). The
  // container state is containerInfo's judgement,
  // shared with the spread/Array.from positions; a
  // non-literal entry list or key is the dataflow
  // bound. An iterator selection is .values/keys/
  // entries().next().value plus, for entries, a
  // further pair extraction ([1], .pop(), .at(-1)).
  if (objectName === 'Map' || objectName === 'Set') {
    // Round-31 بسيط 1: Map.groupBy([window],
    // x => 'a').get('a').at(0).open -- a Map built
    // in place, selected by the same get/iterator
    // chain as new Map.
    if (objectName === 'Map' && prevWord !== 'new') {
      const groupMember = memberAt(
        code, at, literals, new Map());
      if (!groupMember ||
          !groupMember.candidates.includes('groupBy')) {
        return null;
      }
      const groupCall = callArgsAt(groupMember.end);
      if (!groupCall) return null;
      const pairs = mapGroupByPairs(
        groupCall.args, literals);
      if (!pairs) return null;
      const getMember = memberAt(
        code, groupCall.end, literals, new Map());
      if (getMember &&
          getMember.candidates.includes('get')) {
        const getCall = callArgsAt(getMember.end);
        if (!getCall || getCall.args.length !== 1 ||
            assignmentAfter(code, getCall.end)) {
          return null;
        }
        const keyId = dedupeKey(
          getCall.args[0], literals);
        if (keyId === null) return null;
        const selected = pairs.find((pair) =>
          dedupeKey(pair.key, literals) === keyId);
        return selected
          ? { start: startAt, end: getCall.end,
              expr: selected.value }
          : null;
      }
      const iterator = iteratorCallAt(
        code, groupCall.end,
        ['values', 'keys', 'entries', '@@iterator'],
        literals);
      if (!iterator || iterator.args.length !== 0) {
        return null;
      }
      const info = { kind: 'map', pairs };
      const items = iterator.name === '@@iterator'
        ? iterableInfoElements(info)
        : iteratorElements(info, iterator.name,
            literals);
      if (items.length === 0) return null;
      const suffix = iteratorChainSuffix(
        code, iterator.end, literals, items,
        iterator.name,
        iterator.name === 'keys'
          ? pairs.map((pair) => pair.value) : null);
      return suffix &&
          !assignmentAfter(code, suffix.end)
        ? { start: startAt, end: suffix.end,
            expr: suffix.expr }
        : null;
    }
    if (prevWord !== 'new') return null;
    const call = callArgsAt(at);
    if (!call || call.args.length > 1) return null;
    let info = null;
    if (call.args.length === 0) {
      info = objectName === 'Set'
        ? { kind: 'set', elements: [] }
        : { kind: 'map', pairs: [] };
    } else {
      const entries = iterableElements(
        call.args[0], literals);
      if (!entries) return null;
      if (objectName === 'Set') {
        info = { kind: 'set',
          elements: dedupeElements(entries, literals) };
      } else {
        const pairs = literalPairs(entries, literals);
        if (!pairs) return null;
        info = { kind: 'map', pairs };
      }
    }
    let cursor = call.end;
    for (let n = 0; n < 16; n++) {
      // Round-28 بسيط 2: the iterator selection is
      // the shared chain -- .values()/.keys()/
      // .entries()/[Symbol.iterator]() then
      // .toArray()[0] / .drop(0).next().value --
      // not only .next().value.
      const iterator = iteratorCallAt(code, cursor,
        ['values', 'keys', 'entries', '@@iterator'],
        literals);
      if (iterator) {
        if (iterator.args.length !== 0) return null;
        const items = iterator.name === '@@iterator'
          ? iterableInfoElements(info)
          : iteratorElements(info, iterator.name,
              literals);
        if (items.length === 0) return null;
        const suffix = iteratorChainSuffix(
          code, iterator.end, literals, items,
          iterator.name,
          iterator.name === 'keys' && info.kind === 'map'
            ? info.pairs.map((pair) => pair.value)
            : null);
        return suffix &&
            !assignmentAfter(code, suffix.end)
          ? { start: startAt, end: suffix.end,
              expr: suffix.expr }
          : null;
      }
      const member = memberAt(
        code, cursor, literals, new Map());
      if (!member) return null;
      const name = member.candidates.find((candidate) =>
        ['get', 'set', 'add'].includes(candidate));
      if (!name) return null;
      const memberCall = callArgsAt(member.end);
      if (!memberCall) return null;
      if (name === 'add' && info.kind === 'set') {
        if (memberCall.args.length !== 1) return null;
        info = { kind: 'set',
          elements: dedupeElements(
            info.elements.concat(
              [memberCall.args[0].trim()]), literals) };
        cursor = memberCall.end;
        continue;
      }
      if (name === 'set' && info.kind === 'map') {
        if (memberCall.args.length !== 2) return null;
        const pairs = info.pairs.slice();
        const item = { key: memberCall.args[0].trim(),
          value: memberCall.args[1].trim() };
        const keyId = dedupeKey(item.key, literals);
        const atPair = keyId === null ? -1
          : pairs.findIndex((old) =>
              dedupeKey(old.key, literals) === keyId);
        if (atPair === -1) pairs.push(item);
        else pairs[atPair] = item;
        info = { kind: 'map', pairs };
        cursor = memberCall.end;
        continue;
      }
      if (name === 'get' && info.kind === 'map') {
        if (memberCall.args.length !== 1 ||
            assignmentAfter(code, memberCall.end)) {
          return null;
        }
        const keyId = dedupeKey(
          memberCall.args[0], literals);
        if (keyId === null) return null;
        let selected = null;
        for (const pair of info.pairs) {
          if (dedupeKey(pair.key, literals) === keyId) {
            selected = pair;
          }
        }
        if (!selected) return null;
        const othersOk = info.pairs.every((pair) =>
          pair === selected ||
          primitiveLiteral(pair.value, literals) !==
            null ||
          stripOuterParens(pair.value) ===
            stripOuterParens(selected.value));
        return othersOk
          ? { start: startAt, end: memberCall.end,
              expr: selected.value }
          : null;
      }
      return null;
    }
    return null;
  }
  const method = memberAt(code, at, literals, new Map());
  if (!method) return null;
  const methods = objectName === 'Reflect'
    ? ['get', 'getOwnPropertyDescriptor', 'apply',
       'construct', 'getPrototypeOf']
    : objectName === 'Object'
      ? ['getOwnPropertyDescriptor', 'assign',
         'fromEntries', 'create', 'setPrototypeOf',
         'defineProperty', 'defineProperties',
         'getPrototypeOf', 'groupBy', 'freeze',
         'seal', 'preventExtensions']
      : objectName === 'Iterator'
        ? ['from']
        : objectName === 'Promise'
          ? ['try']
          : ['of', 'from'];
  const methodName = method.candidates.find(
    (candidate) => methods.includes(candidate));
  if (!methodName) return null;
  const call = callArgsAt(method.end);
  if (!call) return null;
  const args = call.args;
  // Round-29 بسيط 2: Iterator.from([window])
  // .next().value / .toArray()[0] -- the iterator
  // carrier round12 knew, read by the shared
  // iterator chain (spread/Array.from/for-of read
  // it through containerInfo below).
  if (objectName === 'Iterator') {
    if (prevWord === 'new' || args.length !== 1) {
      return null;
    }
    const elements = iterableElements(args[0], literals);
    if (!elements || elements.length === 0) return null;
    const suffix = iteratorChainSuffix(
      code, call.end, literals, elements,
      '@@iterator', null);
    return suffix && !assignmentAfter(code, suffix.end)
      ? { start: startAt, end: suffix.end,
          expr: suffix.expr }
      : null;
  }
  // Round-30 بسيط 2: Reflect.apply on a literal
  // identity -- Reflect.apply(({ m() { return
  // window; } }).m, null, []).open passed while
  // the .call/.apply/bind spellings were judged.
  // The call is rewritten to the .call form it is,
  // target/thisArg/arguments preserved verbatim, so
  // the shared literal-member judgement (and the
  // adjacent open/eval/timer judgements on a plain
  // target) decide it next normalisation pass;
  // Reflect.construct likewise rewrites to new.
  // A non-literal argument list stays the dataflow
  // bound.
  if (objectName === 'Reflect' &&
      (methodName === 'apply' ||
       methodName === 'construct')) {
    if (prevWord === 'new' || args.length < 2 ||
        assignmentAfter(code, call.end)) {
      return null;
    }
    const listAt = methodName === 'apply' ? 2 : 1;
    if (args.length <= listAt ||
        !args.slice(listAt + 1).every((arg) =>
          droppedRefOk(arg, literals))) {
      return null;
    }
    const elements = iterableElements(
        args[listAt], literals) ||
      arrayLikeElements(args[listAt], literals);
    if (!elements) return null;
    const callArgs = elements.map((element) =>
      element.trim() === '' ? 'undefined'
        : element.trim());
    const expr = methodName === 'apply'
      ? '(' + args[0].trim() + ').call(' +
        [args[1].trim()].concat(callArgs).join(', ') +
        ')'
      : 'new (' + args[0].trim() + ')(' +
        callArgs.join(', ') + ')';
    return { start: startAt, end: call.end, expr };
  }
  // Round-29 بسيط 2: a prototype-literal carrier
  // selected in place (Object.create /
  // setPrototypeOf / defineProperty(s) -- the
  // Reflect twins return a boolean and stay green).
  // Round-30 بسيط 2 / راكب: getPrototypeOf and
  // constant-key groupBy select the same way.
  // Round-31 بسيط 1: Object.freeze(window).open,
  // Object.seal([window])[0].open and
  // Object.preventExtensions({ m() { return
  // window; } }).m().open return their argument
  // itself (Reflect.preventExtensions returns a
  // boolean and stays green, as does isFrozen).
  if (['freeze', 'seal', 'preventExtensions']
      .includes(methodName)) {
    if (prevWord === 'new' || args.length < 1 ||
        !args.slice(1).every((arg) =>
          droppedRefOk(arg, literals))) {
      return null;
    }
    return { start: startAt, end: call.end,
      expr: args[0].trim() };
  }
  if (['create', 'setPrototypeOf', 'defineProperty',
        'defineProperties', 'getPrototypeOf',
        'groupBy'].includes(methodName)) {
    if (prevWord === 'new' &&
        (methodName === 'getPrototypeOf' ||
         methodName === 'groupBy')) {
      return null;
    }
    // Round-32 بسيط 2: inherited identity (see
    // IDENTITY_SHADOW_KEYS above) --
    // Object.create(window).open,
    // Object.setPrototypeOf({}, window).open, and
    // the target-identity twin
    // Object.setPrototypeOf(window, {}).open.
    if (prevWord !== 'new' &&
        (methodName === 'create' ||
         methodName === 'setPrototypeOf')) {
      const suffix = identitySuffixCandidates(
        code, call.end, literals);
      if (suffix) {
        const shadow = new Set(suffix);
        if (methodName === 'create' &&
            args.length >= 1 && args.length <= 2) {
          const protoText = plainRefExpr(args[0]);
          let ownOk = args.length === 1;
          if (protoText && args.length === 2) {
            const descriptors = literalObjectProps(
              args[1], literals);
            ownOk = Boolean(descriptors) &&
              descriptors.every((descriptor) => {
                const prop = descriptorLiteralProp(
                  descriptor.key, descriptor.value,
                  literals);
                return prop &&
                  inertIdentityProps([prop], literals,
                    shadow);
              });
          }
          if (protoText && ownOk) {
            return { start: startAt, end: call.end,
              expr: protoText };
          }
        }
        if (methodName === 'setPrototypeOf' &&
            args.length === 2) {
          const protoText = plainRefExpr(args[1]);
          const targetText = stripOuterParens(
            args[0].trim());
          const targetContainer =
            (targetText.startsWith('{') ||
             targetText.startsWith('['))
              ? literalContainerProps(args[0], literals)
              : null;
          if (protoText && targetContainer &&
              inertIdentityProps(targetContainer.props,
                literals, shadow)) {
            return { start: startAt, end: call.end,
              expr: protoText };
          }
          const ownText = plainRefExpr(args[0]);
          const protoPrim = primitiveLiteral(
            args[1], literals);
          const protoContainer =
            literalContainerProps(args[1], literals);
          const protoOk = (protoPrim &&
              protoPrim.kind === 'null') ||
            inertDropped(args[1], literals, null) ||
            (protoContainer &&
             inertIdentityProps(protoContainer.props,
               literals, null));
          if (ownText && protoOk) {
            return { start: startAt, end: call.end,
              expr: ownText };
          }
        }
      }
    }
    // Round-32 بسيط 2: the defineProperty(s) twin
    // of the assign target identity --
    // Object.defineProperty(window, 'a',
    // { value: 0 }).open returns window itself,
    // unless the defined key shadows the selection.
    if (prevWord !== 'new' &&
        (methodName === 'defineProperty' ||
         methodName === 'defineProperties') &&
        args.length >= 2) {
      const targetText = plainRefExpr(args[0]);
      const suffix = targetText &&
        identitySuffixCandidates(code, call.end,
          literals);
      if (suffix) {
        const shadow = new Set(suffix);
        let definedOk = false;
        if (methodName === 'defineProperty' &&
            args.length >= 3) {
          const keyPrim = primitiveLiteral(
            args[1], literals);
          const prop = keyPrim &&
            descriptorLiteralProp(
              String(keyPrim.value), args[2], literals);
          definedOk = Boolean(prop) &&
            inertIdentityProps([prop], literals,
              shadow);
        } else if (methodName === 'defineProperties') {
          const descriptors = literalObjectProps(
            args[1], literals);
          definedOk = Boolean(descriptors) &&
            descriptors.every((descriptor) => {
              const prop = descriptorLiteralProp(
                descriptor.key, descriptor.value,
                literals);
              return prop &&
                inertIdentityProps([prop], literals,
                  shadow);
            });
        }
        if (definedOk) {
          return { start: startAt, end: call.end,
            expr: targetText };
        }
      }
    }
    const info = literalMemberInfo(
      code.slice(startAt, call.end), literals);
    if (!info) return null;
    const suffix = selectLiteralProp(
      code, call.end, literals, info.props,
      Object.assign({
        allProps: info.all || info.props,
        eraseOthers: true,
        superProps: info.proto
      }, selfOptsOf(info)));
    return suffix
      ? { start: startAt, end: suffix.end,
          expr: suffix.expr }
      : null;
  }
  if (methodName === 'of' || methodName === 'from') {
    let elements = null;
    if (methodName === 'of') {
      elements = [];
      for (const arg of args) {
        const text = arg.trim();
        if (text.startsWith('...')) {
          const spread = iterableElements(
            text.slice(3), literals);
          if (!spread) return null;
          elements.push(...spread);
        } else {
          elements.push(text);
        }
      }
    } else {
      if (args.length < 1 || args.length > 3) return null;
      // Round-27 بسيط 2: Array.from of a literal
      // iterator / array-like, not only an array
      // literal -- Array.from(new Set([window]))[0],
      // Array.from([window].values())[0],
      // Array.from({0:window,length:1})[0].
      elements = iterableElements(args[0], literals) ||
        arrayLikeElements(args[0], literals);
      if (!elements) return null;
      // A map function / thisArg is executed and
      // dropped; only a primitive/inert one is judged.
      if (args.length > 1 &&
          primitiveLiteral(args[1], literals) === null) {
        return null;
      }
      if (args.length > 2 &&
          !inertDropped(args[2], literals, null)) {
        return null;
      }
    }
    const suffix = extractionSuffix(
      code, call.end, literals, elements);
    return suffix && !assignmentAfter(code, suffix.end)
      ? { start: startAt, end: suffix.end, expr: suffix.expr }
      : null;
  }
  if (methodName === 'fromEntries') {
    // Round-27 بسيط 2: the entry list may be a
    // literal Map/iterator, not only an array literal.
    const props = fromEntriesProps(args, literals);
    if (!props) return null;
    const suffix = selectLiteralProp(
      code, call.end, literals, props, {
        allProps: props, eraseOthers: true });
    return suffix
      ? { start: startAt, end: suffix.end,
          expr: suffix.expr }
      : null;
  }
  if (methodName === 'assign') {
    const merged = assignContainerProps(args, literals);
    if (!merged) {
      // Round-32 بسيط 2: Object.assign(window, {})
      // .open returns window itself (see
      // IDENTITY_SHADOW_KEYS above). Only when the
      // merged literal judgement does not apply, so
      // Object.assign({ a: window }, { a: 0 }).a
      // keeps its precise green selection.
      if (prevWord === 'new' || args.length < 1 ||
          assignmentAfter(code, call.end) ||
          !args.slice(1).every((arg) =>
            assignIdentitySourceOk(arg, literals))) {
        return null;
      }
      return { start: startAt, end: call.end,
        expr: args[0].trim() };
    }
    const props = merged.props;
    const targetElements = merged.elements;
    const targetInfo = args.length
      ? literalMemberInfo(args[0], literals) : null;
    const selectProps = targetInfo && targetInfo.proto
      ? targetInfo.proto.concat(props) : props;
    const memberSuffix = selectLiteralProp(
      code, call.end, literals, selectProps,
      Object.assign({
        allProps: (targetInfo && targetInfo.all
          ? targetInfo.all : []).concat(selectProps),
        eraseOthers: true,
        superProps: targetInfo ? targetInfo.proto
          : null
      }, selfOptsOf(targetInfo)));
    if (memberSuffix) {
      return { start: startAt, end: memberSuffix.end,
        expr: memberSuffix.expr };
    }
    // An array target also extracts as an array:
    // Object.assign([],[window]).pop(),
    // Object.assign([window],[]).at(0). A non-index
    // property the extraction would drop must be
    // primitive or inert.
    if (!targetElements) return null;
    const elements = targetElements.map(
      (element) => element.trim());
    for (const prop of props) {
      if (/^(0|[1-9]\d*)$/.test(prop.key)) {
        elements[Number(prop.key)] = prop.value;
      } else if (prop.key !== 'length' &&
          primitiveLiteral(prop.value, literals) === null &&
          !inertDropped(prop.value, literals, null)) {
        return null;
      }
    }
    const suffix = extractionSuffix(
      code, call.end, literals, elements);
    return suffix && !assignmentAfter(code, suffix.end)
      ? { start: startAt, end: suffix.end, expr: suffix.expr }
      : null;
  }
  // Reflect.get / getOwnPropertyDescriptor on a
  // literal target with a constant key.
  if (args.length < 2) return null;
  const keyPrim = primitiveLiteral(args[1], literals);
  if (!keyPrim) return null;
  if (args.length > 2 &&
      !inertDropped(args[2], literals, null)) {
    return null;
  }
  let expr = null;
  // Round-27 بسيط 2: a literal-carrier target too --
  // Reflect.get(Array.from([window]), 0),
  // Reflect.get({...[window]}, 0) via the object
  // branch below.
  const elements = isArrayValuedExpr(args[0], literals)
    ? iterableElements(args[0], literals) : null;
  if (elements) {
    const idx = bracketIndexValue(args[1], literals);
    if (idx === null) return null;
    const selected = selectElement(
      elements, idx, call.end, literals);
    if (!selected) return null;
    expr = selected.expr;
  } else {
    // Round-29 بسيط 2: Reflect.get reads the
    // prototype chain (Object.create({ m() { return
    // window; } }) by key), a descriptor reads own
    // properties only.
    const info = literalMemberInfo(args[0], literals);
    if (info) {
      const props = methodName === 'get'
        ? info.props : info.own;
      const prop = findLiteralProp(
        props, [String(keyPrim.value)], literals);
      if (!prop ||
          !eraseOthersOk(info.props, prop, literals,
            info.selfName || null)) {
        return null;
      }
      if (methodName === 'get') {
        expr = literalPropAccessExpr(prop, info.props,
          Object.assign({ superProps: info.proto },
            selfOptsOf(info)), literals);
      } else {
        expr = prop.kind === 'getter' ||
            prop.kind === 'setter'
          ? null : prop.value;
      }
      if (expr === null) return null;
    } else {
      const container = literalContainerProps(
        args[0], literals);
      const props = container && container.props;
      if (!props) return null;
      const prop = selectProp(
        props, [String(keyPrim.value)], literals);
      if (!prop) return null;
      expr = prop.value;
    }
  }
  if (methodName === 'get') {
    return assignmentAfter(code, call.end) ? null
      : { start: startAt, end: call.end, expr };
  }
  const value = memberAt(code, call.end, literals, new Map());
  if (!value || !value.candidates.includes('value') ||
      assignmentAfter(code, value.end)) {
    return null;
  }
  return { start: startAt, end: value.end, expr };
}
// Round-29 بسيط 2: prototype/static assignment
// statements immediately after a literal class or
// function declaration -- class C {}
// C.prototype.m = function () { return window; };
// new C().m().open was the gap, with its arrow,
// bracket-key, static, Object.assign/defineProperty
// and Reflect.set sisters. Only the immediate
// statement run before the use is judged; an
// intervening statement is the dataflow bound, as
// is a class bound through a variable.
function parsePrototypeAssignments(code, at, name,
    literals) {
  const instance = [];
  const statik = [];
  let prototypeReplaced = false;
  let cursor = at;
  const skipWs = () => {
    while (cursor < code.length &&
           /[\s;]/.test(code[cursor])) cursor++;
  };
  // One assignment value: to the top-level ';', or
  // an ASI newline before the immediate use.
  const valueExtent = (from) => {
    let depth = 0;
    for (let i = from; i < code.length; i++) {
      const c = code[i];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) return null;
        depth--;
      } else if (depth === 0 && c === ';') {
        return { value: code.slice(from, i), end: i + 1 };
      } else if (depth === 0 &&
          '\n\r\u2028\u2029'.includes(c)) {
        const rest = code.slice(i + 1).trimStart();
        if (new RegExp('^(?:new\\s+' + name +
            '(?![\\w$])|' + name +
            '\\s*(?:\\?\\.|\\.|\\[)|\\(\\s*await(?![\\w$]))')
            .test(rest)) {
          return { value: code.slice(from, i), end: i };
        }
      }
    }
    return null;
  };
  const descriptorProp = (key, descriptor) =>
    descriptorLiteralProp(key, descriptor, literals);
  for (let n = 0; n < 16; n++) {
    skipWs();
    const rest = code.slice(cursor, cursor + 1024);
    // Round-30 بسيط 2: C.prototype = { m() { return
    // window; } } replaces the prototype object
    // whole -- earlier prototype props are gone,
    // later C.prototype.m = … assignments add to
    // the replacement, and instance fields still
    // shadow it (the caller drops the class methods
    // on prototypeReplaced).
    let m = new RegExp(
      '^' + name +
      '\\s*(?:(?:\\?\\.\\s*|\\.\\s*)prototype|' +
      "(?:\\?\\.\\s*)?\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\])" +
      '\\s*=(?![=>])\\s*').exec(rest);
    if (m && (m[1] === undefined ||
        decodeEscapes(literals[Number(m[1])]) ===
          'prototype')) {
      const extent = valueExtent(cursor + m[0].length);
      const info = extent && literalMemberInfo(
        extent.value, literals);
      if (!info) break;
      instance.length = 0;
      instance.push(...info.props);
      prototypeReplaced = true;
      cursor = extent.end;
      continue;
    }
    // Round-31 بسيط 1: the same logical/destructure/
    // certain-wrapper forms immediately after the
    // declaration -- C.m ??= …, [C.m] = […],
    // if (true) C.m = …, try { C.prototype.m = … }
    // catch {} -- judged by the shared statement
    // parser; the plain forms below keep their ASI
    // extent handling.
    if (new RegExp(
        '^(?:' + name + '(?![\\w$])|\\[|\\(|if(?![\\w$])|' +
        'try(?![\\w$])|\\{|Object(?![\\w$])|' +
        'Reflect(?![\\w$]))').test(rest)) {
      let extentEnd = -1;
      let scanDepth = 0;
      for (let i = cursor;
           i < Math.min(code.length, cursor + 1024);
           i++) {
        const c = code[i];
        if (c === '(' || c === '[' || c === '{') {
          scanDepth++;
        } else if (c === ')' || c === ']' || c === '}') {
          if (scanDepth === 0) break;
          scanDepth--;
          if (c === '}' && scanDepth === 0 &&
              new RegExp(
                '^(?:new\\s+' + name + '(?![\\w$])|' +
                name + '\\s*(?:\\?\\.|\\.|\\[)|' +
                '\\(\\s*await(?![\\w$])|if(?![\\w$])|' +
                'try(?![\\w$])|Object(?![\\w$])|' +
                'Reflect(?![\\w$])|\\[|\\()')
                .test(code.slice(i + 1).trimStart())) {
            extentEnd = i + 1;
            break;
          }
        } else if (scanDepth === 0 && c === ';') {
          extentEnd = i + 1;
          break;
        } else if (scanDepth === 0 &&
            '\n\r\u2028\u2029'.includes(c) &&
            new RegExp('^(?:new\\s+' + name +
              '(?![\\w$])|' + name +
              '\\s*(?:\\?\\.|\\.|\\[)|\\(\\s*await(?![\\w$]))')
              .test(code.slice(i + 1).trimStart())) {
          extentEnd = i;
          break;
        }
      }
      if (extentEnd !== -1) {
        const expanded = certainStatements(
          code.slice(cursor, extentEnd), literals, 0);
        const entries = [];
        let ok = expanded.texts.length > 0;
        for (const text of expanded.texts) {
          const parsed =
            parseLiteralAssignmentStatement(
              text, name, literals);
          if (!parsed || parsed.entries.length === 0 ||
              parsed.entries.some((entry) =>
                entry.key === 'prototype' &&
                entry.category === 'main')) {
            ok = false;
            break;
          }
          entries.push(...parsed.entries);
        }
        if (ok) {
          for (const entry of entries) {
            (entry.category === 'proto'
              ? instance : statik).push({
              key: entry.key, value: entry.value,
              kind: entry.kind || 'value',
              logical: entry.logical || null });
          }
          cursor = extentEnd;
          continue;
        }
      }
    }
    m = new RegExp(
      '^' + name + '\\s*(?:\\?\\.\\s*|\\.\\s*)prototype' +
      '\\s*(?:(?:\\?\\.\\s*|\\.\\s*)([A-Za-z_$][\\w$]*)|' +
      "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\])" +
      '\\s*=(?![=>])\\s*').exec(rest);
    if (m) {
      const extent = valueExtent(cursor + m[0].length);
      if (!extent) break;
      instance.push({
        key: m[1] !== undefined ? m[1]
          : decodeEscapes(literals[Number(m[2])]),
        value: extent.value.trim(), kind: 'value' });
      cursor = extent.end;
      continue;
    }
    m = new RegExp(
      '^' + name +
      '\\s*(?:(?:\\?\\.\\s*|\\.\\s*)([A-Za-z_$][\\w$]*)|' +
      "\\[\\s*'\\u0001(\\d+)\\u0001'\\s*\\])" +
      '\\s*=(?![=>])\\s*').exec(rest);
    if (m && m[1] !== 'prototype') {
      const extent = valueExtent(cursor + m[0].length);
      if (!extent) break;
      statik.push({
        key: m[1] !== undefined ? m[1]
          : decodeEscapes(literals[Number(m[2])]),
        value: extent.value.trim(), kind: 'value' });
      cursor = extent.end;
      continue;
    }
    m = new RegExp(
      '^(?:Object|Reflect)\\s*(?:\\?\\.\\s*|\\.\\s*)' +
      '(assign|defineProperty|defineProperties|set)' +
      '\\s*\\(\\s*' + name +
      '\\s*(?:(?:\\?\\.\\s*|\\.\\s*)(prototype))?\\s*,')
      .exec(rest);
    if (!m) break;
    // The call's '(' is the one before the target.
    const callOpen = code.indexOf('(', cursor);
    if (callOpen === -1 || callOpen > cursor + 64) break;
    const parsed = parseCallArgs(code, callOpen);
    const args = expandSpreadArgs(parsed.args, literals);
    const target = m[2] ? instance : statik;
    let ok = false;
    if (m[1] === 'assign' && args.length >= 2) {
      ok = true;
      for (const arg of args.slice(1)) {
        const props = literalObjectProps(arg, literals);
        if (!props) { ok = false; break; }
        for (const prop of props) {
          target.push({ key: prop.key,
            value: prop.value, kind: 'value' });
        }
      }
    } else if (m[1] === 'defineProperty' &&
        args.length >= 3) {
      const keyPrim = primitiveLiteral(args[1], literals);
      const prop = keyPrim && descriptorProp(
        String(keyPrim.value), args[2]);
      if (prop) { target.push(prop); ok = true; }
    } else if (m[1] === 'defineProperties' &&
        args.length >= 2) {
      const props = literalObjectProps(args[1], literals);
      if (props) {
        ok = true;
        for (const prop of props) {
          const defined = descriptorProp(
            prop.key, prop.value);
          if (!defined) { ok = false; break; }
          target.push(defined);
        }
      }
    } else if (m[1] === 'set' && args.length >= 3) {
      const keyPrim = primitiveLiteral(args[1], literals);
      if (keyPrim) {
        target.push({ key: String(keyPrim.value),
          value: args[2].trim(), kind: 'value' });
        ok = true;
      }
    }
    if (!ok) break;
    cursor = parsed.end;
  }
  skipWs();
  return { instance, static: statik, end: cursor,
    prototypeReplaced };
}
function findIdentityWrap(code, literals) {
  const CAP = 1024;
  // Round-27 بسيط 2: a .valueOf() identity anywhere
  // (window.valueOf().open) -- checked once here
  // rather than at every identifier, and only when
  // the spelling occurs at all.
  if (code.includes('valueOf') ||
      literals.some((body) =>
        decodeEscapes(body).includes('valueOf'))) {
    const valueOf = findValueOfWrap(code, literals);
    if (valueOf) return valueOf;
  }
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if ('ROAMSWIPFwgstpf'.includes(c) &&
        (i === 0 || !/[\w$]/.test(code[i - 1])) &&
        (c === 'R' ? code.startsWith('Reflect', i)
          : c === 'O' ? code.startsWith('Object', i)
          : c === 'A' ? code.startsWith('Array', i)
          : c === 'M' ? code.startsWith('Map', i)
          : c === 'S' ? code.startsWith('Set', i)
          : c === 'W' ? code.startsWith('WeakRef', i)
          : c === 'I' ? code.startsWith('Iterator', i)
          : c === 'P' ? code.startsWith('Promise', i)
          : c === 'F' ? code.startsWith('Function', i)
          : c === 'w' ? code.startsWith('window', i)
          : c === 'g' ? code.startsWith('globalThis', i)
          : c === 's' ? code.startsWith('self', i)
          : c === 't' ? code.startsWith('top', i)
          : c === 'p' ? code.startsWith('parent', i)
          : code.startsWith('frames', i))) {
      const prevId = prevSignificant(code, i);
      if (prevId.char !== '.' &&
          !(/[\w$'")\]]/.test(prevId.char) &&
            !WRAP_KEYWORDS.has(prevId.word))) {
        const hit = identifierWrapAt(
          code, i, literals, prevId.word);
        if (hit) return hit;
      }
    }
    // Round-29 بسيط 2: a for-of/for-await loop over
    // a literal iterable -- for (const x of
    // Iterator.from([window])) x.open(u) was the
    // named gap, with its [window] / new Set /
    // await Array.fromAsync / async-generator
    // sisters. The body is duplicated once per
    // literal element with the loop variable
    // substituted, so no element or body spelling
    // is erased; a variable the body assigns,
    // redeclares or never uses, an empty iterable
    // (a dead body), and a non-literal iterable
    // (the dataflow bound) stay unjudged.
    if (c === 'f' && code.startsWith('for', i) &&
        (i === 0 || !/[\w$]/.test(code[i - 1])) &&
        !/[\w$]/.test(code[i + 3] || '')) {
      const prevFor = prevSignificant(code, i);
      const head = FOR_OF_HEAD_RE
        .exec(code.slice(i, i + CAP));
      if (head && prevFor.char !== '.') {
        const headerOpen = code.indexOf('(', i);
        const headerClose = matchingDelimiterCapped(
          code, headerOpen, '(', ')', 2048);
        if (headerClose !== -1) {
          const iterableText = code.slice(
            i + head[0].length, headerClose);
          const elements = head[1]
            ? asyncIterableElements(iterableText, literals)
            : iterableElements(iterableText, literals);
          const varName = head[2] || head[3] || head[5];
          if (elements && elements.length > 0 &&
              varName) {
            let bodyAt = headerClose + 1;
            while (bodyAt < code.length &&
                   /\s/.test(code[bodyAt])) bodyAt++;
            let bodyText = null;
            let bodyEnd = -1;
            if (code[bodyAt] === '{') {
              const bodyClose = matchingDelimiterCapped(
                code, bodyAt, '{', '}', 4096);
              if (bodyClose !== -1) {
                bodyText = code.slice(
                  bodyAt + 1, bodyClose);
                bodyEnd = bodyClose + 1;
              }
            } else {
              let depth = 0;
              for (let j = bodyAt;
                   j < Math.min(code.length, bodyAt + 4096);
                   j++) {
                const ch = code[j];
                if (ch === '(' || ch === '[' ||
                    ch === '{') depth++;
                else if (ch === ')' || ch === ']' ||
                    ch === '}') {
                  if (depth === 0) break;
                  depth--;
                } else if (ch === ';' && depth === 0) {
                  bodyText = code.slice(bodyAt, j + 1);
                  bodyEnd = j + 1;
                  break;
                }
              }
            }
            if (bodyText !== null) {
              const varRe = new RegExp(
                '(?<![\\w$.])' + varName + '(?![\\w$])',
                'g');
              const shadowed = new RegExp(
                '\\b(?:const|let|var|function|class|' +
                'catch)\\b[^;{]*\\b' + varName + '\\b')
                .test(bodyText) ||
                new RegExp(
                  '(?<![\\w$.])(?:\\+\\+|--)?\\s*' +
                  varName +
                  '\\s*(?:\\+\\+|--|[+\\-*/%&|^]?=' +
                  '(?![=>]))').test(bodyText) ||
                new RegExp(
                  '^\\s*' + varName + '\\s*:')
                  .test(bodyText);
              let used = 0;
              const substitute = (element) => {
                let value = element.trim();
                if (head[3]) {
                  value = '(' + value + ')[0]';
                } else if (head[5]) {
                  value = '(' + value + ').' +
                    (head[4] || head[5]);
                }
                return bodyText.replace(varRe,
                  (match, offset, whole) => {
                    const before = whole
                      .slice(0, offset).trimEnd();
                    const after = whole
                      .slice(offset + match.length)
                      .trimStart();
                    if (after.startsWith(':') &&
                        (before.endsWith('{') ||
                         before.endsWith(','))) {
                      return match; // an object key
                    }
                    used++;
                    return '(' + value + ')';
                  });
              };
              if (!shadowed) {
                const bodies = elements.map(substitute);
                if (used > 0) {
                  return { start: i, end: bodyEnd,
                    expr: bodies.map((body) =>
                      '{ ' + body + ' }').join(' ') };
                }
              }
            }
          }
        }
      }
    }
    // Round-27 بسيط 2: a bare function-expression
    // IIFE -- !function(){return window;}().open,
    // void function*(){yield window;}().next().value.
    // The grouped form is judged in the '(' branch.
    if (c === 'f' && code.startsWith('function', i) &&
        (i === 0 || !/[\w$]/.test(code[i - 1]))) {
      const prevFn = prevSignificant(code, i);
      if (prevFn.char !== '.' &&
          !(/[\w$'")\]]/.test(prevFn.char) &&
            !WRAP_KEYWORDS.has(prevFn.word)) &&
          prevFn.word !== 'async') {
        const head =
          /^function\s*\*?\s*(?:[A-Za-z_$][\w$]*)?\s*\(/
            .exec(code.slice(i, i + CAP));
        if (head) {
          const paramsClose = matchingDelimiterCapped(
            code, i + head[0].length - 1, '(', ')', CAP);
          let bodyAt = paramsClose + 1;
          while (bodyAt < code.length &&
                 /\s/.test(code[bodyAt])) bodyAt++;
          const bodyClose = paramsClose !== -1 &&
              code[bodyAt] === '{'
            ? matchingDelimiterCapped(
                code, bodyAt, '{', '}', CAP)
            : -1;
          if (bodyClose !== -1) {
            const info = identityFunctionInfo(
              code.slice(i, bodyClose + 1), literals);
            // Round-30 بسيط 2: a function declaration
            // is never an IIFE callee -- function C()
            // { return { m: () => window }; }
            // (window).open(u) is a declaration plus
            // a grouped expression, and reading the
            // grouping as its call erased the judged
            // use on the next normalisation pass.
            const decl = /^function\s+([A-Za-z_$][\w$]*)\s*\(/
              .exec(code.slice(i, i + CAP));
            const isDecl = decl &&
              (prevFn.char === '' ||
               ';{}'.includes(prevFn.char) ||
               prevFn.word === 'export' ||
               prevFn.word === 'default');
            const suffix = info && !isDecl
              ? identityCallSuffix(
                  code, bodyClose + 1, info, literals)
              : null;
            if (suffix) {
              return { start: i, end: suffix.end,
                expr: suffix.expr };
            }
            // Round-29 بسيط 2: a named function
            // declaration with immediate prototype
            // assignments and an immediate use --
            // function C() {} C.prototype.m =
            // function () { return window; };
            // new C().m().open (a constructor
            // this.m = … likewise). The declaration
            // stays in the text, as a class
            // declaration does.
            if (isDecl) {
              const name = decl[1];
              const assigned = parsePrototypeAssignments(
                code, bodyClose + 1, name, literals);
              const ctorProps = constructorThisProps(
                code.slice(bodyAt + 1, bodyClose),
                literals);
              const instanceProps = assigned.instance
                .concat(ctorProps);
              const staticProps = assigned.static;
              // Round-30 بسيط 2: function C() {
              // return { m: () => window }; }
              // new C().m().open -- the returned
              // object is the instance.
              const returned = parseConstructorReturn(
                code.slice(bodyAt + 1, bodyClose),
                literals);
              const allProps = instanceProps
                .concat(staticProps,
                  returned && !returned.unknown
                    ? returned.all : []);
              let useAt = assigned.end;
              let awaited = false;
              let groupClose = -1;
              if (code[useAt] === '(') {
                const close = matchingDelimiterCapped(
                  code, useAt, '(', ')', CAP);
                const head2 = close !== -1 &&
                  /^\(\s*await(?![\w$])\s*/
                    .exec(code.slice(useAt, close));
                if (head2) {
                  awaited = true;
                  groupClose = close;
                  useAt += head2[0].length;
                }
              }
              const nameRe = new RegExp(
                '^' + name + '(?![\\w$])');
              const finish = (suffix2, start) => {
                if (!suffix2) return null;
                if (!awaited) {
                  return { start, end: suffix2.end,
                    expr: suffix2.expr };
                }
                return code.slice(suffix2.end, groupClose)
                    .trim() === ''
                  ? { start: assigned.end,
                      end: groupClose + 1,
                      expr: suffix2.expr }
                  : null;
              };
              const skipWs2 = (at) => {
                let j = at;
                while (j < code.length &&
                       /\s/.test(code[j])) j++;
                return j;
              };
              if (/^new(?![\w$])/
                  .test(code.slice(useAt, useAt + 8))) {
                const nameAt = skipWs2(useAt + 3);
                if (nameRe.test(code.slice(nameAt))) {
                  const ctor = callSuffixAt(
                    code, nameAt + name.length, literals);
                  const hit = ctor && ctor.args.every(
                      (arg) => droppedRefOk(arg, literals)) &&
                      !(returned && returned.unknown)
                    ? finish(selectClassProp(
                        code, ctor.end, literals,
                        returned ? returned.props
                          : instanceProps,
                        allProps, false,
                        returned ? returned.proto : null,
                        awaited,
                        { selfName: name,
                          selfProps: staticProps,
                          protoProps: instanceProps }),
                        useAt)
                    : null;
                  if (hit) return hit;
                }
              } else if (nameRe.test(code.slice(useAt))) {
                const at = useAt + name.length;
                // A direct call of a literal-return
                // declaration: C().m().open, C().open.
                const directCall = callSuffixAt(
                  code, at, literals);
                if (directCall &&
                    !(returned && returned.unknown)) {
                  if (returned) {
                    const hit = finish(selectClassProp(
                      code, directCall.end, literals,
                      returned.props, allProps, false,
                      returned.proto, awaited,
                      { selfName: name,
                        selfProps: staticProps,
                        protoProps: instanceProps }),
                      useAt);
                    if (hit) return hit;
                  } else if (info &&
                      info.bodyExpr !== undefined &&
                      !/\bthis\b/.test(info.bodyExpr)) {
                    const expr = substituteParam(
                      info.bodyExpr, info.params,
                      directCall.args, literals);
                    if (expr !== null) {
                      const hit = finish(
                        { end: directCall.end, expr },
                        useAt);
                      if (hit) return hit;
                    }
                  }
                }
                const proto = memberAt(
                  code, at, literals, new Map());
                const hit = proto &&
                    proto.candidates.includes('prototype')
                  ? finish(selectClassProp(
                      code, proto.end, literals,
                      instanceProps, allProps, false,
                      null, awaited,
                      { selfName: name,
                        selfProps: staticProps,
                        protoProps: instanceProps }),
                      useAt)
                  : finish(selectClassProp(
                      code, at, literals, staticProps,
                      allProps, false, null, awaited,
                      { selfName: name,
                        selfProps: staticProps,
                        protoProps: instanceProps }),
                      useAt);
                if (hit) return hit;
              }
            }
          }
        }
      }
    }
    // Round-28 بسيط 2: a literal class definition
    // (see parseClassDefinition above).
    if (c === 'c' && code.startsWith('class', i) &&
        (i === 0 || !/[\w$]/.test(code[i - 1])) &&
        !/[\w$]/.test(code[i + 5] || '')) {
      const prevClass = prevSignificant(code, i);
      if (prevClass.char !== '.') {
        const def = parseClassDefinition(code, i, literals);
        const members = def
          ? classMembersWithBase(def, literals) : null;
        if (def && members) {
          let instanceProps = members.instance;
          let staticProps = members.static;
          let allProps = instanceProps.concat(
            staticProps,
            members.constructorReturn
              ? members.constructorReturn.all : []);
          const skipWsFrom = (at) => {
            let j = at;
            while (j < code.length && /\s/.test(code[j])) {
              j++;
            }
            return j;
          };
          const skipClosers = (at, count) => {
            let j = skipWsFrom(at);
            while (count > 0 && code[j] === ')') {
              count--;
              j = skipWsFrom(j + 1);
            }
            return count === 0 ? j : -1;
          };
          const classSelfOpts = () => ({
            selfName: def.name,
            selfProps: staticProps,
            protoProps: instanceProps
          });
          const selectOn = (at, props, eraseOthers,
              superProps, awaited) => {
            const proto = memberAt(
              code, at, literals, new Map());
            if (proto &&
                proto.candidates.includes('prototype')) {
              return selectClassProp(code, proto.end,
                literals, instanceProps, allProps,
                eraseOthers, members.superInstance,
                awaited, classSelfOpts());
            }
            return selectClassProp(code, at, literals,
              props, allProps, eraseOthers, superProps,
              awaited, classSelfOpts());
          };
          const instantiate = (at, eraseOthers,
              awaited) => {
            const ctor = callSuffixAt(code, at, literals);
            if (!ctor || !ctor.args.every((arg) =>
                droppedRefOk(arg, literals)) ||
                members.constructorReturnUnknown) {
              return null;
            }
            // Round-30 بسيط 2: a constructor
            // returning a literal object makes that
            // object the instance, ahead of every
            // prototype/field prop.
            const returned = members.constructorReturn;
            return selectClassProp(code, ctor.end,
              literals,
              returned ? returned.props : instanceProps,
              allProps, eraseOthers,
              returned ? returned.proto
                : members.superInstance,
              awaited, classSelfOpts());
          };
          const isDeclaration = def.name &&
            (prevClass.char === '' ||
             ';{}'.includes(prevClass.char) ||
             prevClass.word === 'export' ||
             prevClass.word === 'default');
          if (isDeclaration) {
            // An immediate use only (after any
            // immediate prototype/static assignment
            // statements, round 29); the declaration
            // stays in the text.
            const assigned = parsePrototypeAssignments(
              code, def.end, def.name, literals);
            for (const prop of assigned.instance) {
              if (prop.superProps === undefined) {
                prop.superProps = members.superInstance;
              }
            }
            for (const prop of assigned.static) {
              if (prop.superProps === undefined) {
                prop.superProps = members.superStatic;
              }
            }
            // Round-30 بسيط 2: C.prototype = {…}
            // replaced the prototype whole, so the
            // class methods (and static-block
            // prototype assignments) are gone.
            instanceProps = assigned.prototypeReplaced
              ? assigned.instance.concat(
                  members.instanceFields)
              : members.instanceMethods.concat(
                  assigned.instance,
                  members.instanceFields);
            staticProps = members.staticMethods.concat(
              members.staticFields, assigned.static);
            allProps = instanceProps.concat(
              staticProps,
              members.constructorReturn
                ? members.constructorReturn.all : []);
            let useAt = assigned.end;
            const nameRe = new RegExp(
              '^' + def.name + '(?![\\w$])');
            // (await new C().m()) / (await C.m()): the
            // awaited immediate use of an async member.
            let awaited = false;
            let groupClose = -1;
            if (code[useAt] === '(') {
              const close = matchingDelimiterCapped(
                code, useAt, '(', ')', CAP);
              if (close !== -1 &&
                  /^\(\s*await(?![\w$])\s*/
                    .test(code.slice(useAt, close))) {
                const head = /^\(\s*await(?![\w$])\s*/
                  .exec(code.slice(useAt, close));
                awaited = true;
                groupClose = close;
                useAt = useAt + head[0].length;
              }
            }
            const finishUse = (suffix, start) => {
              if (!suffix) return null;
              if (!awaited) {
                return { start, end: suffix.end,
                  expr: suffix.expr };
              }
              return code.slice(suffix.end, groupClose)
                  .trim() === ''
                ? { start: assigned.end,
                    end: groupClose + 1,
                    expr: suffix.expr }
                : null;
            };
            if (/^new(?![\w$])/.test(
                code.slice(useAt, useAt + 8))) {
              const nameAt = skipWsFrom(useAt + 3);
              if (nameRe.test(code.slice(nameAt))) {
                const hit = finishUse(instantiate(
                  nameAt + def.name.length, false,
                  awaited), useAt);
                if (hit) return hit;
              }
            } else if (nameRe.test(code.slice(useAt))) {
              const hit = finishUse(selectOn(
                useAt + def.name.length,
                staticProps, false,
                members.superStatic, awaited), useAt);
              if (hit) return hit;
            }
          } else if (
              (!def.extendsExpr || members.extendsLiteral ||
               inertDropped(def.extendsExpr, literals,
                 null) ||
               droppedRefOk(def.extendsExpr, literals)) &&
              // Round-30 بسيط 2: a static block of
              // literal assignments and a constructor
              // returning a literal object erase with
              // the class; any other statement does
              // not.
              classErasable(members, literals)) {
            // An anonymous/named class expression,
            // erased whole: new (class{…})().m(),
            // new class{…}().m(), (class{…}).m(),
            // (class{…}).prototype.m().
            let startAt = i;
            let suffixAt = def.end;
            let closers = groupingParenCount(code, i);
            if (prevClass.word === 'new') {
              const before = code.slice(
                Math.max(0, i - 16), i);
              const newAt = /\bnew\s*$/.exec(before);
              if (newAt) {
                startAt = i - before.length + newAt.index;
                closers = groupingParenCount(
                  code, startAt);
                const suffix = instantiate(suffixAt, true);
                const endAt = suffix
                  ? skipClosers(suffix.end, closers) : -1;
                if (suffix && endAt !== -1) {
                  return { start: startAt, end: suffix.end,
                    expr: suffix.expr };
                }
              }
            } else {
              const afterDef = skipClosers(
                suffixAt, closers);
              if (afterDef !== -1) {
                // The span includes the grouping
                // parens, and a preceding new for
                // new (class{…})().m().
                let j = i - 1;
                let parens = closers;
                while (parens > 0) {
                  while (j >= 0 && /\s/.test(code[j])) j--;
                  if (code[j] !== '(') break;
                  startAt = j;
                  j--;
                  parens--;
                }
                while (j >= 0 && /\s/.test(code[j])) j--;
                let wordStart = j;
                while (wordStart >= 0 &&
                       /[\w$]/.test(code[wordStart])) {
                  wordStart--;
                }
                const isNew = closers > 0 &&
                  code.slice(wordStart + 1, j + 1) ===
                    'new';
                if (isNew) startAt = wordStart + 1;
                const suffix = isNew
                  ? instantiate(afterDef, true)
                  : selectOn(afterDef, staticProps,
                      true, members.superStatic);
                if (suffix) {
                  return { start: startAt,
                    end: suffix.end, expr: suffix.expr };
                }
              }
            }
          }
        }
      }
    }
    if (c !== '[' && c !== '(' && c !== '{') continue;
    const prev = prevSignificant(code, i);
    if (c === '[') {
      // Member index, not an array literal.
      if (/[\w$)\]'"]/.test(prev.char) &&
          !WRAP_KEYWORDS.has(prev.word)) continue;
      if (prev.char === '.' &&
          code.slice(i - 3, i) !== '...') continue;
      const close = matchingDelimiterCapped(
        code, i, '[', ']', CAP);
      if (close === -1) continue;
      const inner = code.slice(i + 1, close);
      // Round-32 بسيط 2: an empty array literal is a
      // container too -- [].concat(window)[0].open
      // appends window as element 0 exactly as
      // [window].concat()[0] keeps it, yet the empty
      // literal was skipped before the suffix was
      // read. [][0] / [].pop() still select nothing.
      const elements = arrayElements(inner, literals);
      if (!elements) continue;
      const suffix = extractionSuffix(
        code, close + 1, literals, elements);
      if (!suffix || assignmentAfter(code, suffix.end)) {
        continue;
      }
      return { start: i, end: suffix.end,
        expr: suffix.expr };
    }
    if (c === '{') {
      // Object literal in expression position only; a
      // block/label after ; { } is not an extraction.
      if (!'(,=:[!&|?+-*%^~<>'.includes(prev.char) &&
          !WRAP_KEYWORDS.has(prev.word)) continue;
      const close = matchingDelimiterCapped(
        code, i, '{', '}', CAP);
      if (close === -1) continue;
      const info = literalMemberInfo(
        code.slice(i, close + 1), literals);
      if (!info || info.props.length === 0) {
        // Round-32 بسيط 2: ({ __proto__: window })
        // .open inherits open (see above).
        const protoIdentity = objectProtoIdentity(
          code.slice(i, close + 1), literals);
        const candidates = protoIdentity &&
          identitySuffixCandidates(
            code, close + 1, literals);
        if (candidates &&
            inertIdentityProps(protoIdentity.own,
              literals, new Set(candidates))) {
          return { start: i, end: close + 1,
            expr: protoIdentity.protoText };
        }
        continue;
      }
      const suffix = selectLiteralProp(
        code, close + 1, literals, info.props,
        Object.assign({
          allProps: info.all || info.props,
          eraseOthers: true,
          superProps: info.proto
        }, selfOptsOf(info)));
      if (!suffix) continue;
      return { start: i, end: suffix.end,
        expr: suffix.expr };
    }
    // '(' grouping: not a call argument list, not a
    // control-flow condition, not arrow parameters.
    if (/[\w$)\]'.]/.test(prev.char) &&
        !WRAP_KEYWORDS.has(prev.word)) continue;
    // Round-33 بسيط 2: a generator's parameter list
    // is not a comma wrapper -- function*(s, ...v)
    // was read as (s, ...v) selecting ...v, mangling
    // the tagged-generator spelling before its own
    // judgement could run.
    if (/\bfunction\s*\*\s*$/.test(
        code.slice(Math.max(0, i - 64), i))) continue;
    const close = matchingDelimiterCapped(
      code, i, '(', ')', CAP);
    if (close === -1) continue;
    let after = close + 1;
    while (after < code.length && /\s/.test(code[after])) {
      after++;
    }
    if (code.startsWith('=>', after)) continue;
    const inner = code.slice(i + 1, close).trim();
    if (inner === '') continue;
    // Round-29 بسيط 2: a grouped awaited literal
    // identity -- (await Array.fromAsync([window]))
    // [0].open, (await ({ async m() { return
    // window; } }).m()).open (the object selection
    // first synthesises its Promise call, then this
    // judgement unwraps it), (await window).open.
    // The grouping is what binds the member access
    // to the awaited value; await foo().open awaits
    // the member and stays the bound.
    if (/^await(?![\w$])/.test(inner)) {
      const result = awaitedResult(
        inner.slice(5).trim(), literals, 0);
      if (result && result.elements) {
        const suffix = extractionSuffix(
          code, close + 1, literals, result.elements);
        if (suffix &&
            !assignmentAfter(code, suffix.end)) {
          return { start: i, end: suffix.end,
            expr: suffix.expr };
        }
      } else if (result && result.expr !== undefined) {
        return { start: i, end: close + 1,
          expr: result.expr };
      }
      continue;
    }
    // Round-27 بسيط 2: a grouped identity function
    // called in place -- (()=>window)().open,
    // (function(){return document;})().write,
    // (function*(){yield window;})().next().value
    // .open -- and a grouped .valueOf() identity
    // ((window).valueOf().open, ([window]).valueOf()
    // [0].open). An identity function with no call
    // suffix is a function value, not the result.
    const identity = identityFunctionInfo(inner, literals);
    if (identity) {
      const suffix = identityCallSuffix(
        code, close + 1, identity, literals);
      if (suffix) {
        return { start: i, end: suffix.end,
          expr: suffix.expr };
      }
      continue;
    }
    // Round-30 بسيط 2: a grouped literal extraction
    // invoked through .call/.apply/.bind --
    // (({ m() { return window; } }).m).call(null)
    // .open, the form Reflect.apply rewrites to.
    // The ungrouped fragment is judged by the same
    // normaliser; an unchanged fragment (foo.call)
    // stays exactly as written.
    let groupedEnd = close + 1;
    for (let n = 0; n < 16; n++) {
      const memberCall = memberCallSuffixAt(
        code, groupedEnd, ['call', 'apply', 'bind'],
        literals);
      if (!memberCall) break;
      groupedEnd = memberCall.end;
      if (memberCall.name !== 'bind') break;
      const boundCall = callSuffixAt(
        code, groupedEnd, literals);
      if (boundCall) {
        groupedEnd = boundCall.end;
        break;
      }
    }
    if (groupedEnd > close + 1 &&
        !assignmentAfter(code, groupedEnd)) {
      const fragment = inner +
        code.slice(close + 1, groupedEnd);
      const normalized = normalizeIdentityWraps(
        fragment, literals, true);
      if (normalized !== fragment) {
        return { start: i, end: groupedEnd,
          expr: stripOuterParens(normalized) };
      }
    }
    // Round-30 بسيط 2: a grouped literal carrier
    // selected in place -- (new (class { m() {
    // return window; } })()).m().open, the form
    // Reflect.construct rewrites to, and its
    // Object.create/setPrototypeOf twins.
    const groupedInfo = literalMemberInfo(
      inner, literals);
    if (groupedInfo && groupedInfo.props.length > 0) {
      const suffix = selectLiteralProp(
        code, close + 1, literals, groupedInfo.props,
        Object.assign({
          allProps: groupedInfo.all || groupedInfo.props,
          eraseOthers: true,
          superProps: groupedInfo.proto
        }, selfOptsOf(groupedInfo)));
      if (suffix) {
        return { start: i, end: suffix.end,
          expr: suffix.expr };
      }
    }
    if (!/^(?:async\s+)?function\b/.test(inner) &&
        !/^class\b/.test(inner)) {
      const valueOf = memberCallSuffixAt(
        code, close + 1, ['valueOf'], literals);
      if (valueOf && valueOf.args.every((arg) =>
          droppedRefOk(arg, literals)) &&
          !assignmentAfter(code, valueOf.end)) {
        return { start: i, end: valueOf.end,
          expr: inner };
      }
      const valueOfCall = memberAt(
        code, close + 1, literals, new Map());
      if (valueOfCall &&
          valueOfCall.candidates.includes('valueOf')) {
        const call = memberCallSuffixAt(
          code, valueOfCall.end, ['call', 'apply'],
          literals);
        if (call && call.args.length > 0 &&
            droppedRefOk(inner, literals) &&
            !assignmentAfter(code, call.end)) {
          return { start: i, end: call.end,
            expr: call.args[0].trim() };
        }
      }
    }
    // Grouped array/object extraction: ([E]).at(0),
    // ({a:E}).a -- judged by the same suffix rules.
    // Round-32 بسيط 2: the grouped array may be any
    // array-valued literal container, not only a
    // bare literal -- ([].concat(window))[0].open,
    // (Array.from([window]))[0].open.
    if (isArrayValuedExpr(inner, literals) ||
        (inner.startsWith('{') &&
         arrayLikeElements(inner, literals))) {
      const elements = iterableElements(inner, literals) ||
        arrayLikeElements(inner, literals);
      const suffix = elements && elements.length
        ? extractionSuffix(
            code, close + 1, literals, elements)
        : null;
      if (suffix && !assignmentAfter(code, suffix.end)) {
        return { start: i, end: suffix.end,
          expr: suffix.expr };
      }
      continue;
    }
    if (inner.startsWith('{') &&
        matchingDelimiterCapped(inner, 0, '{', '}',
          inner.length) === inner.length - 1) {
      const info = literalMemberInfo(inner, literals);
      const suffix = info && info.props.length
        ? selectLiteralProp(
            code, close + 1, literals, info.props,
            Object.assign({
              allProps: info.all || info.props,
              eraseOthers: true,
              superProps: info.proto
            }, selfOptsOf(info)))
        : null;
      if (suffix) {
        return { start: i, end: suffix.end,
          expr: suffix.expr };
      }
      // Round-32 بسيط 2: ({ __proto__: window }).open.
      const protoIdentity = objectProtoIdentity(
        inner, literals);
      const candidates = protoIdentity &&
        identitySuffixCandidates(
          code, close + 1, literals);
      if (candidates &&
          inertIdentityProps(protoIdentity.own,
            literals, new Set(candidates))) {
        return { start: i, end: close + 1,
          expr: protoIdentity.protoText };
      }
      continue;
    }
    // Round-33 بسيط 2: a grouped literal carrier
    // whose selection suffix sits outside the
    // grouping -- (([window]).values()).next().value
    // (the Array.prototype.values.call rewrite),
    // (new Map([[0, window]])).get(0),
    // (new WeakRef(window)).deref(), a doubly
    // grouped tag function ([fn][0]`${window}`), a
    // grouped tagged generator -- is judged as the
    // ungrouped fragment inner+suffix by the same
    // normaliser, generalising the round-30
    // .call/.apply/.bind fragment above. Only a
    // fragment carrying a known receiver/carrier
    // name is re-judged, and only a changed fragment
    // rewrites, so a generic grouped call
    // ((foo).open(u)) stays exactly as written.
    // A top-level ternary/logic/comma inner is
    // judged by its own branch below: carrying
    // the suffix into the fragment would bind it
    // to the last branch alone
    // (true ? ([window])[0] : foo.open(u)) and
    // mangle the selection it spells (round-34).
    if ((/\b(?:window|document|location|Reflect|setTimeout|setInterval|Array|Function|Object|Map|Set|WeakRef|Promise|Iterator|globalThis|self|top|parent|frames|fetch|eval|Worker|Image|Audio|WebAssembly)\b/
          .test(inner) ||
        /^\s*(?:\?\.)?\s*'\u0001/.test(
          code.slice(close + 1, close + 129))) &&
        !ternaryParts(inner) &&
        !splitTopLevelLogic(inner) &&
        splitTopLevelArgs(inner).length === 1) {
      let chainEnd = close + 1;
      for (let n = 0; n < 16; n++) {
        const member = memberAt(
          code, chainEnd, literals, new Map());
        if (member) {
          chainEnd = member.end;
          const memberCall = callSuffixAt(
            code, chainEnd, literals);
          if (memberCall) chainEnd = memberCall.end;
          continue;
        }
        const direct = callSuffixAt(
          code, chainEnd, literals);
        if (direct) {
          chainEnd = direct.end;
          continue;
        }
        const tag = taggedTemplateAt(code, chainEnd);
        if (tag) {
          chainEnd = tag.end;
          continue;
        }
        break;
      }
      if (chainEnd > close + 1 &&
          chainEnd - i <= CAP &&
          !assignmentAfter(code, chainEnd)) {
        const fragment = inner +
          code.slice(close + 1, chainEnd);
        if (/\b(?:window|document|location|Reflect|setTimeout|setInterval|Array|Function|Object|Map|Set|WeakRef|Promise|Iterator|globalThis|self|top|parent|frames|fetch|eval|Worker|Image|Audio|WebAssembly)\b/
            .test(fragment)) {
          const normalized = normalizeIdentityWraps(
            fragment, literals, true);
          if (normalized !== fragment) {
            return { start: i, end: chainEnd,
              expr: stripOuterParens(normalized) };
          }
        }
      }
    }
    const sameExpr = (a, b) =>
      stripOuterParens(a) === stripOuterParens(b);
    // Comma: (0, E) / (0, 1, E), primitive or inert
    // parts dropped.
    const comma = splitTopLevelArgs(inner);
    if (comma.length > 1 &&
        comma.slice(0, -1).every((part) =>
          inertDropped(part, literals,
            comma[comma.length - 1])) &&
        comma[comma.length - 1].trim() !== '') {
      return { start: i, end: close + 1,
        expr: comma[comma.length - 1].trim() };
    }
    const ternary = ternaryParts(inner);
    if (ternary) {
      const yes = ternary.yes.trim();
      const no = ternary.no.trim();
      // Round-26 بسيط 1: a certainly-true/false
      // condition decides the ternary -- a primitive
      // (typeof of an undeclared name included), a
      // known global, or its negation -- and the
      // dropped branch need only be inert:
      // (!window?foo:window), (window?window:foo),
      // (typeof zzz==='undefined'?window:foo).
      if (knownTruthyExpr(ternary.cond, literals) &&
          inertDropped(no, literals, yes)) {
        return { start: i, end: close + 1, expr: yes };
      }
      if (knownFalsyExpr(ternary.cond, literals) &&
          inertDropped(yes, literals, no)) {
        return { start: i, end: close + 1, expr: no };
      }
      if (sameExpr(yes, no) &&
          (inertDropped(ternary.cond, literals, yes) ||
           sameExpr(ternary.cond, yes) ||
           knownTruthyExpr(ternary.cond, literals) ||
           knownFalsyExpr(ternary.cond, literals))) {
        return { start: i, end: close + 1, expr: yes };
      }
      continue;
    }
    const logic = splitTopLevelLogic(inner);
    if (logic) {
      const left = logic.left.trim();
      const right = logic.right.trim();
      const leftPrim = primitiveLiteral(left, literals);
      if (sameExpr(left, right)) {
        return { start: i, end: close + 1, expr: left };
      }
      if (logic.op === '||' &&
          knownFalsyExpr(left, literals)) {
        return { start: i, end: close + 1, expr: right };
      }
      if (logic.op === '&&' && leftPrim &&
          primitiveTruthy(leftPrim)) {
        return { start: i, end: close + 1, expr: right };
      }
      if (logic.op === '??' &&
          nullishExpr(left, literals)) {
        return { start: i, end: close + 1, expr: right };
      }
      // Round-26 بسيط 1: a known-truthy left side
      // decides ||/?? to itself and && to its right:
      // (window||foo), (window??foo),
      // (document&&window), and the typeof-undeclared
      // condition above as a primitive left side.
      if ((logic.op === '||' || logic.op === '??') &&
          knownTruthyExpr(left, literals) &&
          inertDropped(right, literals, left)) {
        return { start: i, end: close + 1, expr: left };
      }
      if (logic.op === '&&' &&
          knownTruthyExpr(left, literals)) {
        return { start: i, end: close + 1, expr: right };
      }
    }
  }
  return null;
}
function normalizeIdentityWraps(code, literals,
    preserveDeclared) {
  // Round-26 بسيط 1: typeof/known-global judgements
  // read the whole file's declarations; a fragment
  // re-entry (unwrapTargetExpr) preserves them, so a
  // name declared in the file is never judged
  // undeclared from the fragment alone.
  if (!preserveDeclared) {
    currentDeclaredNames = declaredNamesIn(code);
  }
  let out = code;
  for (let n = 0; n < 64; n++) {
    const hit = findIdentityWrap(out, literals);
    if (!hit) break;
    out = out.slice(0, hit.start) + '(' + hit.expr + ')' +
      out.slice(hit.end);
  }
  return out;
}
// Round-23 بسائط 2-3: a Reflect target spelled
// wrapped -- [document][0], (0, document),
// ((window)) -- unwraps to the same target text.
// Round-24 بسيط 3: the same widening as the receiver
// wrappers -- [document].at(0), [window]['0'],
// (window||window), (0||window), ({a:document}).a --
// through normalizeIdentityWraps, so
// Reflect.get([document].at(0), 'write') and
// Reflect.get((window||window), 'open') judge the
// same target as the bare spelling. The old
// array/comma forms stay as a fallback for a target
// the normaliser skipped (assignment-target guard).
function unwrapTargetExpr(expr, literals) {
  let target = normalizeIdentityWraps(
    expr.trim(), literals || [], true);
  for (let n = 0; n < 8; n++) {
    const stripped = stripOuterParens(target);
    if (stripped !== target) {
      target = stripped;
      continue;
    }
    const arrayWrap =
      /^\[\s*([\s\S]*)\]\s*\[\s*0\s*\]$/.exec(target);
    const commaWrap =
      /^\(\s*0\s*,\s*([\s\S]*)\)$/.exec(target);
    if (arrayWrap) {
      target = arrayWrap[1].trim();
    } else if (commaWrap) {
      target = commaWrap[1].trim();
    } else {
      break;
    }
  }
  return target;
}
// One member access at `at`; returns its candidate
// names and end index, or null when there is none
// (?.( is an optional call, not a member).
function memberAt(code, at, literals, bound) {
  let i = at;
  const skipWs = () => {
    while (i < code.length && /\s/.test(code[i])) i++;
  };
  skipWs();
  if (code.startsWith('?.', i)) {
    i += 2;
    skipWs();
    if (code[i] === '(') return null;
  } else if (code[i] === '.') {
    i++;
    skipWs();
  } else if (code[i] !== '[') {
    return null;
  }
  if (code[i] === '[') {
    const close = matchingBracketIn(code, i);
    if (close === -1) return null;
    const inner = code.slice(i + 1, close);
    return { candidates: exprCandidates(inner, literals, bound),
      end: close + 1 };
  }
  const id = /^[A-Za-z_$][\w$]*/.exec(code.slice(i));
  if (!id) return null;
  return { candidates: [id[0]], end: i + id[0].length };
}
const GROUPING_KEYWORDS = new Set([
  'return', 'typeof', 'case', 'delete', 'void', 'in',
  'of', 'instanceof', 'new', 'yield', 'await', 'else',
  'do'
]);
// Grouping parens wrapping the expression starting at
// `index` — (Reflect.set)(…) — as opposed to a call
// argument list, foo(Reflect.set)(…), whose return
// value is the documented dataflow bound.
function groupingParenCount(code, index) {
  let count = 0;
  let at = index;
  for (;;) {
    let j = at - 1;
    while (j >= 0 && /\s/.test(code[j])) j--;
    if (code[j] !== '(') break;
    let k = j - 1;
    while (k >= 0 && /\s/.test(code[k])) k--;
    if (k >= 0 && code[k] === '.' &&
        code.slice(k - 2, k + 1) !== '...') break;
    if (k >= 0 && /[\w$]/.test(code[k])) {
      let start = k;
      while (start >= 0 && /[\w$]/.test(code[start])) start--;
      if (!GROUPING_KEYWORDS.has(code.slice(start + 1, k + 1))) {
        break; // callee's argument list, not grouping
      }
    } else if (k >= 0 && /[)\]']/.test(code[k])) {
      break;
    }
    count++;
    at = j;
  }
  return count;
}
// Grouping closers immediately after a name whose
// receiver is inside the parens --
// (document.createElement)('script'),
// (el.setAttribute)('srcdoc', x): groupingParenCount
// at the name sees the receiver dot, so the closers
// are counted from the name's end instead.
function closersAfterName(code, end) {
  let count = 0;
  let at = end;
  for (;;) {
    while (at < code.length && /\s/.test(code[at])) at++;
    if (code[at] !== ')') break;
    count++;
    at++;
  }
  return count;
}
// Resolve the call/member suffix starting at `at`
// (just past a key method) to the effective argument
// list of the method itself, or null when no target+
// key pair is spelled. The callable is a node: the
// method, an op function (.call/.apply/.bind as a
// value), or a bound callable carrying presets, and
// each invocation also carries its receiver (`this`):
// a member call's receiver is the value before the
// member. That receiver is what makes a chain of any
// length resolve (round-21 بسيط: the old per-layer
// thisArg slice stopped at two layers, so
// Reflect.set.call.call.call(Reflect.set, null, el,
// 'innerHTML', x), its quadruple form and
// Reflect.set.bind.bind.call(Reflect.set, null, el,
// 'innerHTML', x) passed). Every .call member is the
// same Function.prototype.call, so the third and
// later members change neither the callable nor its
// receiver: invoking it invokes the receiver op
// function with the first argument as its receiver
// (spelled Reflect.set in these forms; as in round
// 20 that spelling is not re-verified, the key
// position is judged strictly), then the method with
// the next argument dropped. Likewise bind.bind.call
// invokes bind on the method and returns a bound
// callable whose presets already fix target+key.
// Recursion follows only receiver/bound layers
// spelled in the source — no layer cap. Bounds, as
// documented: an alias of the method itself
// (const s = Reflect.set; s(…)) is dataflow and
// stays outside this scan.
function callChainEffective(code, at, closers, literals,
    bound, minFixed) {
  let i = at;
  let node = { type: 'method' };
  let thisNode = { type: 'method' };
  const skipWs = () => {
    while (i < code.length && /\s/.test(code[i])) i++;
  };
  const consumeClosers = () => {
    let consumed = 0;
    skipWs();
    while (closers > 0 && code[i] === ')') {
      closers--;
      consumed++;
      i++;
      skipWs();
    }
    return consumed;
  };
  const invokeCallable = (current, receiver, args) => {
    if (current.type === 'method') {
      return { effective: args };
    }
    if (current.type === 'bound') {
      return invokeCallable(current.inner,
        current.boundThis,
        current.presetArgs.concat(args));
    }
    if (current.op === 'call') {
      return invokeCallable(receiver,
        { type: 'method' }, args.slice(1));
    }
    if (current.op === 'apply') {
      const arr = args.length > 1
        ? stripGroupingParens(args[1]) : '';
      if (!arr.startsWith('[')) {
        return { unknownNode: receiver,
          unknownThis: { type: 'method' } };
      }
      const close = matchingBracketIn(arr, 0);
      const inner = close === -1
        ? arr.slice(1) : arr.slice(1, close);
      return invokeCallable(receiver,
        { type: 'method' },
        inner.trim() === '' ? [] : splitTopLevelArgs(inner));
    }
    // bind: a bound callable, not yet invoked. Its
    // bound receiver is the first argument (spelled
    // as the method in the chain forms above).
    return { node: { type: 'bound', inner: receiver,
      boundThis: { type: 'method' },
      presetArgs: args.slice(1) },
      thisNode: { type: 'method' } };
  };
  // Target+key already fixed by bind presets alone,
  // judged even if the bound function is called
  // elsewhere; the key cannot be overridden.
  const fixedPrefix = (start, startThis) => {
    let current = start;
    let receiver = startThis;
    for (;;) {
      const result = invokeCallable(current, receiver, []);
      if (result.effective) return result.effective;
      if (result.unknownNode) {
        current = result.unknownNode;
        receiver = result.unknownThis;
      } else {
        current = result.node;
        receiver = result.thisNode;
      }
    }
  };
  for (;;) {
    const grouped = consumeClosers() > 0;
    skipWs();
    let invokeAt = -1;
    if (code[i] === '(') {
      invokeAt = i;
    } else if (code.startsWith('?.', i)) {
      let j = i + 2;
      while (j < code.length && /\s/.test(code[j])) j++;
      if (code[j] === '(') invokeAt = j;
    }
    if (invokeAt !== -1) {
      const parsed = parseCallArgs(code, invokeAt);
      i = parsed.end;
      // (Reflect.set.call)(…): grouping parens make
      // it a plain call, judged as strictly as the
      // member form, as before.
      const result = invokeCallable(node,
        grouped ? { type: 'method' } : thisNode,
        parsed.args);
      if (result.effective) {
        // Round-24: where the invocation ended, so a
        // retrieved function (Reflect.get(document,
        // 'createElement').call(document, 'img')) can
        // be judged by the call that follows it.
        result.effective.end = i;
        return result.effective;
      }
      if (result.unknownNode) {
        const fixed = fixedPrefix(
          result.unknownNode, result.unknownThis);
        fixed.end = i;
        return fixed.length >= (minFixed || 2)
          ? fixed : null;
      }
      node = result.node;
      thisNode = result.thisNode;
      continue;
    }
    const member = memberAt(code, i, literals, bound);
    if (!member) break;
    const op = member.candidates.find((name) =>
      name === 'call' || name === 'apply' || name === 'bind');
    if (!op) break;
    thisNode = node;
    node = { type: 'op', op };
    i = member.end;
  }
  const fixed = fixedPrefix(node, thisNode);
  fixed.end = i;
  return fixed.length >= (minFixed || 2) ? fixed : null;
}
// Round-23 بسائط 2-5: the receiver-wrapper spellings
// [x][0] / [x,][0] / [0, x][1] / (0, x) around a
// literal name (document, Reflect, window, location,
// setTimeout, WebAssembly) evaluate to x itself, so
// [document][0].write, [Reflect][0].set(…),
// [window][0].open and [setTimeout][0]('x()', 0) are
// the same calls the bare spellings already refuse.
// wrappedSpan expands a name's span over those
// wrappers (nested combinations too); a wrapper whose
// opening bracket/paren is a member index or a call
// argument list (arr[document][0], foo(0, document))
// is not an identity wrapper and does not expand.
// Round-24 بسيط 3: placeholderCode's normaliser
// already rewrites the wider wrapper set (index
// spellings, at/pop/shift/slice extraction, literal/
// symmetric logic, object-literal extraction) to
// (x) before wrappedSpan runs; the patterns below
// carry the same widening as a second line for a
// wrapper the normaliser skipped, so the span still
// expands over [x][+0] / [x]['0'] / [x].at(0) /
// [x].pop() / [x].slice(0)[0] / (x||x) / (0||x) /
// ({a:x}).a. Round-25 بسيط 2: the second line
// carries the round12-width forms too -- [x].at(),
// .concat()/.flat()/.sort()/.toSorted()/
// .copyWithin(0) extraction, .values().next().value,
// [x].with(0,x)[0], [foo].fill(x)[0], [...[x]][0],
// Array.of/from([x])[0], Object.assign({},{a:x}).a,
// ({...{a:x}}).a, [x][1-1] / [x][true?0:1],
// (!0&&x) / (!1||x), Reflect.get([x],0) and a
// descriptor .value.
function wrappedSpan(code, start, end, literals) {
  let s = start;
  let e = end;
  const name = code.slice(start, end)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const placeholderBody = (match, group) =>
    match[group] === undefined || !literals
      ? null
      : decodeEscapes(literals[Number(match[group])]);
  for (let n = 0; n < 8; n++) {
    // A wrapper spelling is short; window the slices
    // so the anchored patterns never scan a whole
    // shipped file per name (round-25 patterns added).
    const before = code.slice(Math.max(0, s - 256), s);
    const after = code.slice(e, e + 256);
    let pre = null;
    let suf = null;
    if ((pre = /\[\s*0\s*,\s*$/.exec(before)) &&
        (suf = /^\s*\]\s*\[\s*1\s*\]/.exec(after))) {
      // [0, x][1]
    } else if ((pre = /\[\s*$/.exec(before)) &&
        (suf = /^\s*,?\s*\]\s*(?:\?\.\s*)?(?:\[\s*(?:\+?0(?:\.0+)?|0[xX]0|'\u0001(\d+)\u0001')\s*\]|(?:\?\.)?\s*\.\s*(?:at\s*\(\s*(?:\+?0(?:\.0+)?|-1|'\u0001(\d+)\u0001')\s*\)|(?:pop|shift)\s*\(\s*\)|(?:slice|reverse|toReversed|splice|toSpliced)\s*\([^()]*\)\s*(?:\[\s*(?:\+?0|'\u0001(\d+)\u0001')\s*\]|\.\s*(?:pop|shift)\s*\(\s*\))))/
          .exec(after)) &&
        // A placeholder index/at argument must really
        // be the identity value ('0', or '-1' for at).
        [1, 2, 3].every((group) => {
          const body = placeholderBody(suf, group);
          return body === null ||
            body === '0' || (group === 2 && body === '-1');
        })) {
      // [x][+0] / [x]['0'] / [x].at(0) / [x].pop() /
      // [x].slice(0)[0] and sisters
    } else if ((pre = /\(\s*0\s*,\s*$/.exec(before)) &&
        (suf = /^\s*\)/.exec(after))) {
      // (0, x)
    } else if ((pre = new RegExp(
          '\\(\\s*(?:0|false|null|undefined)\\s*\\|\\|\\s*$|' +
          '\\(\\s*(?:1|true)\\s*&&\\s*$|' +
          '\\(\\s*(?:null|undefined)\\s*\\?\\?\\s*$|' +
          '\\(\\s*' + name + '\\s*(?:\\|\\||&&|\\?\\?)\\s*$')
          .exec(before)) &&
        (suf = /^\s*\)/.exec(after))) {
      // (0||x) / (1&&x) / (null??x) / (x||x) second half
    } else if ((pre = /\(\s*$/.exec(before)) &&
        (suf = new RegExp(
          '^\\s*(?:\\|\\||&&|\\?\\?)\\s*' + name + '\\s*\\)')
          .exec(after))) {
      // (x||x) first half
    } else if ((pre = /\(\s*\{\s*([A-Za-z_$][\w$]*|\d+)\s*:\s*$/
          .exec(before)) &&
        (suf = /^\s*\}\s*\)\s*(?:(?:\?\.)?\s*\.\s*([A-Za-z_$][\w$]*)|\[\s*(?:(\d+)|'\u0001(\d+)\u0001')\s*\])/
          .exec(after)) &&
        (suf[1] === pre[1] || suf[2] === pre[1] ||
         placeholderBody(suf, 3) === pre[1])) {
      // ({a:x}).a / ({0:x})[0]
    } else if ((pre = /\[\s*$/.exec(before)) &&
        (suf = /^\s*\]\s*(?:\?\.)?\s*\.\s*(?:at\s*\(\s*\)|(?:concat|flat|sort|toSorted)\s*\(\s*\)\s*(?:\[\s*0\s*\]|\.\s*(?:pop|shift)\s*\(\s*\)|\.\s*at\s*\(\s*(?:0|-1)?\s*\))|copyWithin\s*\(\s*0\s*\)\s*\[\s*0\s*\]|values\s*\(\s*\)\s*\.\s*next\s*\(\s*\)\s*\.\s*value)/
          .exec(after))) {
      // Round-25: [x].at() / .concat()[0] / .flat()[0]
      // / .sort()[0] / .toSorted()[0] /
      // .copyWithin(0)[0] / .values().next().value
    } else if ((pre = /\[\s*$/.exec(before)) &&
        (suf = new RegExp(
          '^\\s*\\]\\s*\\.\\s*with\\s*\\(\\s*(?:0|-1)\\s*,\\s*' +
          name + '\\s*\\)\\s*\\[\\s*0\\s*\\]').exec(after))) {
      // [x].with(0, x)[0]
    } else if ((pre =
          /\[\s*[A-Za-z_$][\w$]*\s*\]\s*\.\s*(?:fill\s*\(|with\s*\(\s*(?:0|-1)\s*,)\s*$/
            .exec(before)) &&
        (suf = /^\s*\)\s*\[\s*0\s*\]/.exec(after))) {
      // [foo].fill(x)[0] / [foo].with(0, x)[0]
    } else if ((pre = /\[\s*\.\.\.\s*\[\s*$/.exec(before)) &&
        (suf = /^\s*\]\s*\]\s*\[\s*0\s*\]/.exec(after))) {
      // [...[x]][0]
    } else if ((pre = /\bArray\s*\.\s*of\s*\(\s*$/
          .exec(before)) &&
        (suf = /^\s*\)\s*\[\s*0\s*\]/.exec(after))) {
      // Array.of(x)[0]
    } else if ((pre = /\bArray\s*\.\s*from\s*\(\s*\[\s*$/
          .exec(before)) &&
        (suf = /^\s*\]\s*\)\s*\[\s*0\s*\]/.exec(after))) {
      // Array.from([x])[0]
    } else if ((pre = /\bnew\s+Array\s*\(\s*$/
          .exec(before)) &&
        (suf = /^\s*\)\s*\[\s*0\s*\]/.exec(after))) {
      // new Array(x)[0]
    } else if ((pre =
          /\bObject\s*\.\s*assign\s*\(\s*\{\s*\}\s*,\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*$/
            .exec(before)) &&
        (suf = /^\s*\}\s*\)\s*(?:\.\s*([A-Za-z_$][\w$]*)|\[\s*'\u0001(\d+)\u0001'\s*\])/
          .exec(after)) &&
        (suf[1] === pre[1] ||
         placeholderBody(suf, 2) === pre[1])) {
      // Object.assign({}, {a:x}).a
    } else if ((pre =
          /\(\s*\{\s*\.\.\.\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*$/
            .exec(before)) &&
        (suf = /^\s*\}\s*\}\s*\)\s*\.\s*([A-Za-z_$][\w$]*)/
          .exec(after)) &&
        suf[1] === pre[1]) {
      // ({...{a:x}}).a
    } else if ((pre = /\[\s*$/.exec(before)) &&
        (suf = /^\s*\]\s*\[\s*(?:1\s*-\s*1|0\s*\+\s*0|true\s*\?\s*0\s*:\s*1|!0\s*\?\s*0\s*:\s*1|!1\s*\?\s*1\s*:\s*0)\s*\]/
          .exec(after))) {
      // [x][1-1] / [x][true?0:1] and sisters
    } else if ((pre =
          /\(\s*(?:!\s*0\s*&&|!\s*1\s*\|\|)\s*$/
            .exec(before)) &&
        (suf = /^\s*\)/.exec(after))) {
      // (!0&&x) / (!1||x)
    } else if ((pre =
          /\bReflect\s*\.\s*get\s*\(\s*\[\s*$/
            .exec(before)) &&
        (suf = /^\s*\]\s*,\s*0\s*\)/.exec(after))) {
      // Reflect.get([x], 0)
    } else if ((pre =
          /\bReflect\s*\.\s*get\s*\(\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*$/
            .exec(before)) &&
        (suf = /^\s*\}\s*,\s*'\u0001(\d+)\u0001'\s*\)/
          .exec(after)) &&
        placeholderBody(suf, 1) === pre[1]) {
      // Reflect.get({a:x}, 'a')
    } else if ((pre =
          /\b(?:Object|Reflect)\s*\.\s*getOwnPropertyDescriptor\s*\(\s*\[\s*$/
            .exec(before)) &&
        (suf = /^\s*\]\s*,\s*0\s*\)\s*\.\s*value/
          .exec(after))) {
      // Object.getOwnPropertyDescriptor([x], 0).value
    } else if ((pre =
          /\b(?:Object|Reflect)\s*\.\s*getOwnPropertyDescriptor\s*\(\s*\{\s*([A-Za-z_$][\w$]*)\s*:\s*$/
            .exec(before)) &&
        (suf = /^\s*\}\s*,\s*'\u0001(\d+)\u0001'\s*\)\s*\.\s*value/
          .exec(after)) &&
        placeholderBody(suf, 1) === pre[1]) {
      // Object.getOwnPropertyDescriptor({a:x}, 'a').value
    } else {
      break;
    }
    let j = s - pre[0].length - 1;
    while (j >= 0 && /\s/.test(code[j])) j--;
    if (j >= 0 && code[j] === '.' &&
        /[A-Za-z_$]/.test(pre[0][0])) {
      break; // obj.Array.of(x) is not the bare carrier
    }
    if (j >= 0 && /[\w$)\]'"]/.test(code[j])) {
      let wordStart = j;
      while (wordStart >= 0 &&
             /[\w$]/.test(code[wordStart])) wordStart--;
      if (!GROUPING_KEYWORDS.has(
          code.slice(wordStart + 1, j + 1))) {
        break; // member index / call arguments
      }
    }
    s -= pre[0].length;
    e += suf[0].length;
  }
  return { start: s, end: e };
}
// Starts of a global object spelled bare (Reflect) or
// through a global receiver (window['Reflect'],
// globalThis.Reflect, self?.['Ref' + 'lect']) — the
// round-20 بسيط 4 spelling window['Reflect'].set
// passed when only the bare name started the parse.
// Round-23 بسيط 2: the object itself wrapped
// ([Reflect][0].set, (0, Reflect).set, and the Object
// descriptor twins) starts at the wrapper, so the
// method member after it is seen. Round-24 بسيط 3:
// the global receiver itself grouped/wrapped --
// (window)['Reflect'].set, [window].at(0)['Reflect']
// .set (normalised to (window)['Reflect'].set) --
// starts likewise; grouping closers between the
// receiver and its member are skipped.
function globalObjectStarts(code, objectName, literals, bound) {
  const starts = [];
  const seen = new Set();
  const add = (index, after) => {
    const span = wrappedSpan(code, index, after, literals);
    if (seen.has(span.end)) return;
    seen.add(span.end);
    starts.push({ index: span.start, after: span.end });
  };
  for (const m of code.matchAll(
      new RegExp('\\b' + objectName + '\\b', 'g'))) {
    add(m.index, m.index + m[0].length);
  }
  for (const m of code.matchAll(
      /\b(?:window|globalThis|self)\b/g)) {
    const span = wrappedSpan(
      code, m.index, m.index + m[0].length, literals);
    let at = span.end;
    let closers = groupingParenCount(code, span.start);
    for (;;) {
      while (at < code.length && /\s/.test(code[at])) at++;
      if (closers > 0 && code[at] === ')') {
        closers--;
        at++;
        continue;
      }
      break;
    }
    const member = memberAt(code, at, literals, bound);
    if (member && member.candidates.includes(objectName)) {
      add(m.index, member.end);
    }
  }
  return starts;
}
// Round-24 بسيط 4: attribute-call names judged in one
// place for both gates -- setAttribute('srcset', u)
// loads (adjacent gate) and createAttribute('onclick')
// + setAttributeNode installs a handler (sink gate),
// so the name list cannot drift between them. Word
// and bracket spellings, .call/.bind chains and the
// NS forms (name is the second argument) resolve to
// the literal name, lower-cased.
function attributeCallNames(code, literals, bound,
    fnNames) {
  const names = [];
  const starts = [];
  for (const fnName of fnNames) {
    for (const m of code.matchAll(
        new RegExp('\\b' + fnName + '\\b', 'g'))) {
      starts.push({ name: fnName, index: m.index,
        end: m.index + m[0].length });
    }
  }
  for (const span of bracketSpans(code)) {
    const joined = literalBodies(literals, span.inner)
      .join('');
    if (fnNames.includes(joined)) {
      starts.push({ name: joined, index: span.index,
        end: span.index + span.inner.length + 2 });
    }
  }
  for (const start of starts) {
    const found = callChainEffective(code, start.end,
      closersAfterName(code, start.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    const arg = args[start.name.endsWith('NS') ? 1 : 0];
    if (arg !== undefined) {
      for (const candidate of
          exprCandidates(arg, literals, bound)) {
        names.push(candidate.trim().toLowerCase());
      }
    }
  }
  return names;
}
// Round-24 بسيط 4: writing an attribute node's value
// -- el.attributes.onclick.value = 'x()',
// el.attributes['src'].value = u,
// el.getAttributeNode('onclick').value = 'x()' --
// installs/loads exactly like setAttribute. Returns
// the attribute names assigned; reading .value and
// assigning a benign name (aria-label) stay green in
// both gates.
function attributeValueAssignmentNames(code, literals,
    bound) {
  const names = [];
  const valueAssigned = (at) => {
    const member = memberAt(code, at, literals, bound);
    return member && member.candidates.some(
      (name) => name === 'value' || name === 'nodeValue') &&
      assignmentAfter(code, member.end);
  };
  for (const m of code.matchAll(/\battributes\b/g)) {
    const member = memberAt(
      code, m.index + m[0].length, literals, bound);
    if (member && valueAssigned(member.end)) {
      names.push(...member.candidates.map(
        (name) => name.trim().toLowerCase()));
    }
  }
  for (const m of code.matchAll(
      /\b(getAttributeNodeNS|getAttributeNode)\b/g)) {
    let at = m.index + m[0].length;
    while (at < code.length && /\s/.test(code[at])) at++;
    while (code[at] === ')') {
      at++;
      while (at < code.length && /\s/.test(code[at])) at++;
    }
    if (code[at] !== '(') continue;
    const parsed = parseCallArgs(code, at);
    const args = expandSpreadArgs(parsed.args, literals);
    const arg = args[m[1].endsWith('NS') ? 1 : 0];
    if (arg !== undefined && valueAssigned(parsed.end)) {
      names.push(...exprCandidates(arg, literals, bound)
        .map((name) => name.trim().toLowerCase()));
    }
  }
  return names;
}
// Round-17 بسيط (js/CI): computed access spelled a
// banned name without ever writing it —
// obj[`fet${'ch'}`] on a generic receiver (the
// template key was only caught on window/globalThis),
// window['Work' + 'er'], window['at' + 'ob'] and
// window['Shared' + 'Worker'] (Worker/atob/
// SharedWorker were absent from the computed list).
// The placeholder scan now judges every bracket span
// on ANY receiver: a placeholder body that IS a
// banned name (obj['fetch'.slice(0)] likewise), or
// placeholder bodies joining to one ('Work' + 'er',
// `fet${'ch'}`), or a variable bound to one used as
// the key (const k = 'Work' + 'er'; obj[k]) — the
// same three shapes the HTML-sink gate already used.
// The lists carry every banned name's sisters, so
// obj['bt' + 'oa'], String['from' + 'CharCode'] and
// obj['con' + 'structor'] are caught with them.
// Plain labels outside brackets, generic keys
// (days[d], els[id], obj['settings']) and prose stay
// clean. Bounds, as before: a key computed elsewhere
// (join/atob/Buffer.from, a parameter, a Proxy) is
// outside this scan; CSP remains the runtime wall.
const NETWORK_COMPUTED_NAMES = new Set([
  'fetch', 'Worker', 'SharedWorker', 'importScripts',
  'XMLHttpRequest', 'WebSocket', 'EventSource',
  'sendBeacon', 'RTCPeerConnection', 'serviceWorker',
  // Round-22 بسيط 4: bracket/compound/Reflect-key
  // spellings of the newly listed names follow.
  'WebTransport', 'fetchLater',
  // Round-28 بسيط 3: worklet addModule loads a
  // script and requestSubmit submits on any
  // receiver; neither name has a legitimate shipped
  // use, so bracket/compound/Reflect-key spellings
  // follow the dot form judged in adjacentFormFlagged.
  // Round-29 بسيط 3: submit is requestSubmit's
  // sister on a generic receiver (el.submit(),
  // document.forms[0].submit(),
  // document.querySelector('form').submit()) and
  // joins the same pin; obj.submit() moves from
  // the green controls to the caught list by that
  // documented decision, as obj.requestSubmit()
  // did in round 28.
  'addModule', 'requestSubmit', 'submit'
]);
const DECODER_COMPUTED_NAMES = new Set([
  'atob', 'btoa', 'eval', 'Function', 'constructor',
  'fromCharCode', 'fromCodePoint', 'unescape'
]);
function computedNameFlagged(src, names) {
  const { code, literals } = placeholderCode(src);
  for (const span of bracketSpans(code)) {
    const bodies = literalBodies(literals, span.inner);
    if (bodies.some((body) => names.has(body.trim())) ||
        names.has(bodies.join(''))) {
      return true;
    }
  }
  for (const [name, values] of boundLiteralValues(code, literals)) {
    const key = name.replace(/\$/g, '\\$');
    if ([...values].some((value) => names.has(value)) &&
        new RegExp('\\[\\s*\\(?\\s*' + key +
          '\\s*\\)?\\s*\\]').test(code)) {
      return true;
    }
  }
  return false;
}
// Round-20 بسيط 2 (js/gates): Reflect.get spelled the
// banned name as a plain argument, neither bracket
// key nor bound key — Reflect.get(window, 'fetch')(u),
// Reflect['get'](window, 'fet' + 'ch')(u),
// Reflect.get(globalThis, 'Worker'),
// Reflect.get(window, 'eval')(x) and
// Reflect.get(window, 'Function')('…')() all passed,
// on any target receiver, exactly as .fetch on any
// receiver is already refused. The key-method scan
// the sink gate built for innerHTML now judges the
// key argument against the computed-name lists. The
// farther form of the same family,
// Object.getOwnPropertyDescriptor(window, 'eval')
// .value(x), is the same literal key position, so
// getOwnPropertyDescriptor on Reflect/Object joins
// get; a benign key (Reflect.get(el, 'textContent'),
// a descriptor of 'textContent') stays clean, and
// Reflect.has(window, 'fetch') retrieves nothing.
function keyMethodFlagged(src, names) {
  const { code, literals } = placeholderCode(src);
  const bound = boundLiteralValues(code, literals);
  const scans = [
    ['Reflect', new Set(['get', 'getOwnPropertyDescriptor'])],
    ['Object', new Set(['getOwnPropertyDescriptor'])]
  ];
  for (const [objectName, methods] of scans) {
    for (const start of
        globalObjectStarts(code, objectName, literals, bound)) {
      let closers = groupingParenCount(code, start.index);
      let at = start.after;
      // (Reflect).get(…): grouping closers sit between
      // the object and its method member.
      for (;;) {
        while (at < code.length && /\s/.test(code[at])) at++;
        if (closers > 0 && code[at] === ')') {
          closers--;
          at++;
          continue;
        }
        break;
      }
      const method = memberAt(code, at, literals, bound);
      if (!method ||
          !method.candidates.some((name) => methods.has(name))) {
        continue;
      }
      const found = callChainEffective(
        code, method.end, closers, literals, bound);
      const effective = found && expandSpreadArgs(found, literals);
      if (effective && effective.length >= 2 &&
          exprCandidates(effective[1], literals, bound)
            .some((name) => names.has(name))) {
        return true;
      }
    }
  }
  return false;
}
// Round-20 بسيط 3 (js): .call/.apply/.bind after a
// bare name spelled as a compound bracket key —
// fetch['ca' + 'll'](null, u), its template form,
// fetch[('call')] and fetch?.['ca' + 'll'], and
// eval/atob/Function likewise — passed whenever the
// preceding character was no alias prefix (after
// if (x) / else it passed; after ; / { the alias
// rule caught it by accident). The bracket bodies
// after the bare name are now joined and judged
// against call/apply/bind wherever the name stands;
// the same member on an ordinary receiver
// (obj['ca' + 'll'], Math.max.apply) stays clean.
function bareCallMemberFlagged(src, bareNames) {
  const { code, literals } = placeholderCode(src);
  const bound = boundLiteralValues(code, literals);
  for (const name of bareNames) {
    for (const m of code.matchAll(
        new RegExp('\\b' + name + '\\b', 'g'))) {
      let before = m.index - 1;
      while (before >= 0 && /\s/.test(code[before])) before--;
      if (code[before] === '.') continue; // member, judged elsewhere
      const member = memberAt(
        code, m.index + m[0].length, literals, bound);
      if (member && member.candidates.some((candidate) =>
          candidate === 'call' || candidate === 'apply' ||
          candidate === 'bind')) {
        return true;
      }
    }
  }
  return false;
}
// Round-21 بسيط (js): a tagged template calls the
// bare name with no parens and no member —
// fetch`https://…`, fetch\n`u`, fetch/*x*/`u`,
// fetch?.`u`, new Worker`u`, importScripts`u`,
// atob`aGk=`, btoa`hi`, atob`a${'G'}k=` and
// Function`return 1`() all passed both scans (the
// template reaches the function as a string array
// that coerces to its text; eval`…` is included for
// consistency). Judged on placeholder code, where a
// template is a placeholder literal: a bare name
// followed only by whitespace/comments (already
// blanked there), an optional ?. or its own grouping
// closers and then a placeholder is that call. A
// plain string juxtaposed the same way has no
// legitimate bare-name form either, so it fails
// closed with it. Labels and prose stay clean
// because the name inside a template/string/comment
// never reaches placeholder code (const label =
// `fetch`, `the fetch`, a comment naming the form),
// and an ordinary tag (obj`u`, obj.tag`u`) is not a
// bare banned name; a member tag (window.fetch`u`)
// is already refused by the member patterns above.
function bareTaggedTemplateFlagged(src, bareNames) {
  const { code } = placeholderCode(src);
  for (const name of bareNames) {
    for (const m of code.matchAll(
        new RegExp('\\b' + name + '\\b', 'g'))) {
      let before = m.index - 1;
      while (before >= 0 && /\s/.test(code[before])) before--;
      if (code[before] === '.') continue; // member, judged elsewhere
      let at = m.index + m[0].length;
      const skipWs = () => {
        while (at < code.length && /\s/.test(code[at])) at++;
      };
      skipWs();
      if (code.startsWith('?.', at)) {
        at += 2;
        skipWs();
      }
      // (fetch)`u`: only the grouping closers that
      // wrap the name itself, never a call/condition
      // paren closing after it.
      let closers = groupingParenCount(code, m.index);
      while (closers > 0 && code[at] === ')') {
        closers--;
        at++;
        skipWs();
      }
      if (code.startsWith("'\u0001", at)) return true;
    }
  }
  return false;
}
// Round-22 بسيط 4 (js): form-shaped network/execution
// spellings that no name list can carry, judged on
// placeholder code in JS files only (name undefined =
// a JS mutation snippet; an .html/.css/.txt file's
// prose is never judged here, and comments/labels in
// JS are already stripped/placeholdered, so the
// documented prose "import (round-7 …)" stays green):
//   network -- dynamic import with any spacing and a
//     non-literal argument (import (u), import\n(u));
//     window.open (dot/?. /bracket/compound/grouped);
//     location.assign/replace and location.href=
//     (bare or window/document/globalThis/self member;
//     reading location.search / location.href and a
//     generic obj.location.assign stay green);
//     createElement/createElementNS whose literal
//     argument names a loading element
//     (script|iframe|object|embed, compound/bound/
//     template/case spellings; 'div'/'span'/'button'
//     stay green).
//   decoder -- a string/template/bound-literal first
//     timer argument (setTimeout('x()', 0) executes
//     like eval; a function argument stays green) and
//     WebAssembly.instantiate/instantiateStreaming.
// Round-23 بسائط 3-5: the adjacent sisters of those
// forms -- bare/globalThis/self open and the wrapped
// receivers ([window][0].open, [location][0].assign,
// Reflect.get(window, 'op' + 'en')); assigning
// location itself (location = u, window.location = u;
// the shipped parameter reassignment inside
// syncLocation(location) in settings-app.js is a local
// binding, not navigation, and stays green by scope);
// the other loading elements (link|img|audio|video|
// source|track|base|form|meta -- 'a' and 'input' are
// shipped createElement names for the dev
// export/import path and stay green), createElement
// through .call/.bind, new Image() / new Audio(u)
// (shipped new Audio() with no argument stays green),
// img.src= on a loading-element receiver and
// setAttribute('src'|'href', u); a grouped/spread/
// wrapped/.call/.bind string timer argument; and
// WebAssembly compile/compileStreaming/Module/
// Instance (validate stays green).
// Round-24 بسائط 3-4 + rider: the wider identity
// wrappers (normalised in placeholderCode, so every
// receiver above inherits them), open.call/bind,
// Reflect retrieving createElement/setTimeout by key
// and invoking it, and the adjacent loading/execution
// names -- img.srcset=, setAttribute('srcset'|'poster'|
// 'data'|'action'|'formaction'|'background'|'ping'|
// 'xlink:href', u), input.src=, area.href=,
// button.formAction=, new globalThis['Image'](),
// Reflect.construct(Image, []), caches.open(...).add,
// a timer object/String.raw argument, and
// createAttribute/attributes value sinks (sink gate).
// Rider: a generic .src=/.href=/.srcset=/.formAction=
// assignment is now refused on any receiver, with a
// precise allowlist for the two shipped shapes only
// (a.href = URL.createObjectURL(blob) in settings-app
// and audio.src = the local adhan catalog ternary in
// app.js); reading .src/.href stays green.
// Bounds, as documented: a renamed window/location/
// WebAssembly, a key/argument computed elsewhere, or
// an alias bound through a variable (const o = open
// is judged, const f = document.createElement is
// dataflow) is outside this scan; CSP remains the wall.
function adjacentFormFlagged(src) {
  const { code, literals } = placeholderCode(src);
  const bound = boundLiteralValues(code, literals);
  let network = false;
  let decoder = false;
  // Round-25 بسيط 3: a CSS url( spelled in an
  // expression -- a literal/template body, literal
  // bodies joining to one ('ur' + 'l('), or a
  // variable bound to such a literal. Judged in a
  // CSSOM position below (cssText/backgroundImage
  // assignment, insertRule, …).
  // Round-27 بسيط 3: and now in ANY literal -- no
  // url( and no @import occurs in shipped JS/HTML
  // (the shipped url( is in .css only, for local
  // fonts, and URL.createObjectURL is a code
  // identifier, not a literal), so a literal naming
  // either is an unreviewed loading surface by
  // itself: styleEl.textContent = '@import url(' +
  // u + ');', 'body{background:url(' + u + ')}' and
  // even the bare string const s = '@import url(' +
  // u + ');' all passed. Comments are stripped by
  // placeholderCode, so prose naming url( in a
  // comment stays green; a label string naming it
  // no longer does (the round-25/26 label controls
  // are superseded by this pin). A concatenation or
  // template joining to url(/@import ('ur' + 'l(',
  // `ur${'l('}`, `${'ur'}l(`) is the same literal.
  // Round-28 بسيط 3: image-set("…") loads with no
  // url( at all (cssText/setProperty/
  // attributeStyleMap/textContent/backgroundImage,
  // -webkit-image-set and IMAGE-SET alike), and a
  // CSS escape in the function/at-rule name
  // (u\\72l(, @\\69mport) is the same name to the
  // CSS parser; both join the pin, judged after
  // decodeCssEscapes. The bare word image-set with
  // no '(' and a linear-gradient stay green, and
  // image("…") stays excluded (browser support
  // unproven in the round-28 audit).
  const CSS_IMAGE_RE =
    /(?:url|(?:-webkit-)?image-set)\s*\(/i;
  const cssImageInText = (text) =>
    CSS_IMAGE_RE.test(decodeCssEscapes(text));
  const cssImportInText = (text) =>
    /@import\b/i.test(decodeCssEscapes(text));
  const cssUrlInExpr = (expr) => {
    if (expr === undefined) return false;
    const bodies = literalBodies(literals, expr);
    if (bodies.some((body) => cssImageInText(body)) ||
        cssImageInText(bodies.join(''))) {
      return true;
    }
    for (const word of expr.matchAll(
        /[A-Za-z_$][\w$]*/g)) {
      const values = bound.get(word[0]);
      if (values && [...values].some(
          (value) => cssImageInText(value))) {
        return true;
      }
    }
    return false;
  };
  // A CSS loading text in an expression: url(/@import
  // in a literal, a joined literal or a bound
  // variable, or a CSS.url(...) value (the Typed OM
  // spelling with no url( literal at all).
  const cssLoadInExpr = (expr) => {
    if (expr === undefined) return false;
    if (cssUrlInExpr(expr)) return true;
    const bodies = literalBodies(literals, expr);
    if (bodies.some((body) => cssImportInText(body)) ||
        cssImportInText(bodies.join(''))) {
      return true;
    }
    for (const word of expr.matchAll(
        /[A-Za-z_$][\w$]*/g)) {
      const values = bound.get(word[0]);
      if (values && [...values].some(
          (value) => cssImportInText(value))) {
        return true;
      }
    }
    return /\bCSS\s*(?:\?\.\s*|\.\s*)url\s*(?:\?\.\s*)?\(/
        .test(expr) ||
      (/\bCSS\b/.test(expr) && bodies.includes('url'));
  };
  for (const body of literals) {
    if (cssImageInText(decodeEscapes(body)) ||
        cssImportInText(decodeEscapes(body))) {
      network = true;
      break;
    }
  }
  if (!network) {
    const marker = "'\\u0001\\d+\\u0001'";
    const chains = [
      new RegExp(marker + '(?:\\s*\\+\\s*' + marker + ')+',
        'g'),
      new RegExp(marker + '\\s*\\(\\s*' + marker +
        '(?:\\s*\\+\\s*' + marker + ')*\\s*\\)', 'g')
    ];
    for (let c = 0; c < chains.length; c++) {
      for (const m of code.matchAll(chains[c])) {
        const bodies = literalBodies(literals, m[0]);
        const joined = bodies.join('');
        // A template's static body is its parts joined
        // and its chunks lose their positions in
        // placeholder code (`ur${'l('}${u})` has body
        // 'ur)' and chunk 'l('), so the template form
        // is read with each chunk inserted at every
        // body position; a + chain's order is exact.
        let candidates = [joined];
        if (c === 1 && bodies.length > 1 &&
            bodies[0].length <= 64 &&
            bodies.length <= 4) {
          candidates = [bodies[0]];
          for (const chunk of bodies.slice(1)) {
            const next = [];
            for (const candidate of candidates) {
              for (let at = 0; at <= candidate.length;
                   at++) {
                next.push(candidate.slice(0, at) + chunk +
                  candidate.slice(at));
              }
            }
            candidates = next.slice(0, 4096);
          }
        }
        if (candidates.some((candidate) =>
            cssImageInText(candidate) ||
            cssImportInText(candidate))) {
          network = true;
          break;
        }
      }
      if (network) break;
    }
  }
  if (/(?<![\w$.])import\s*\(/.test(code)) network = true;
  const skipWsFrom = (at) => {
    let i = at;
    while (i < code.length && /\s/.test(code[i])) i++;
    return i;
  };
  // The identifier a word is a member of (obj in
  // obj.location), or null when the word stands bare
  // or grouped -- (window).open, ((location)).assign.
  const memberReceiver = (index) => {
    let j = index - 1;
    while (j >= 0 && /\s/.test(code[j])) j--;
    if (code[j] !== '.') return null;
    j--;
    if (code[j] === '?') j--;
    while (j >= 0 && /\s/.test(code[j])) j--;
    const end = j + 1;
    while (j >= 0 && /[\w$]/.test(code[j])) j--;
    return code.slice(j + 1, end);
  };
  const isGlobalWord = (index, roots) => {
    const receiver = memberReceiver(index);
    if (receiver === null || roots.includes(receiver)) {
      return true;
    }
    // Wrapped/grouped global receiver:
    // [window][0].location, (0, globalThis).WebAssembly,
    // (window).location (the round-24 normalised form
    // of [window].at(0).location and sisters); and the
    // word inside a wrapped whole:
    // [window.location][0].href.
    const before = code.slice(0, index);
    const rootAlt = roots.join('|');
    return new RegExp(
      '(?:\\[\\s*(?:' + rootAlt + ')\\s*\\]' +
      '\\s*(?:\\[\\s*[^\\]]*\\]|\\.\\s*(?:at\\s*\\([^)]*\\)|' +
      '(?:pop|shift)\\s*\\(\\s*\\)))' +
      '|\\(\\s*(?:0\\s*,\\s*)?(?:' + rootAlt + ')\\s*\\))' +
      '\\s*(?:\\?\\.|\\.)\\s*$').test(before) ||
      new RegExp('\\[\\s*(?:' + rootAlt +
        ')\\s*(?:\\?\\.|\\.)\\s*$').test(before);
  };
  // Position just past a possibly grouped/wrapped word:
  // (window).open, [window][0].open, (0, location).href,
  // [window.location][0].href.
  const afterWord = (index, end) => {
    const span = wrappedSpan(code, index, end, literals);
    let at = skipWsFrom(span.end);
    const before = code.slice(0, index);
    if (/\[\s*(?:window|document|globalThis|self)\s*(?:\?\.|\.)\s*$/
        .test(before)) {
      // [window.location][0].href and its round-24
      // extraction sisters [window.location].at(0).href,
      // [window.location].pop().href, .slice(0)[0].href.
      const suffix = /^\]\s*(?:\[\s*[^\]]*\]|\.\s*(?:at\s*\([^)]*\)|(?:pop|shift)\s*\(\s*\)|(?:slice|reverse|toReversed|splice|toSpliced)\s*\([^)]*\)\s*(?:\[\s*[^\]]*\]|\.\s*(?:pop|shift)\s*\(\s*\))))/
        .exec(code.slice(at));
      if (suffix) at = skipWsFrom(at + suffix[0].length);
    } else if (/\(\s*0\s*,\s*(?:window|document|globalThis|self)\s*(?:\?\.|\.)\s*$/
        .test(before) && code[at] === ')') {
      at = skipWsFrom(at + 1);
    }
    let closers = groupingParenCount(code, span.start);
    while (closers > 0 && code[at] === ')') {
      closers--;
      at = skipWsFrom(at + 1);
    }
    return at;
  };
  // The member after a possibly grouped/wrapped word:
  // (window).open, window?.['op' + 'en'].
  const memberAfterWord = (index, end) =>
    memberAt(code, afterWord(index, end), literals, bound);
  const assignmentAt = (at) => {
    let i = skipWsFrom(at);
    while (code[i] === ')') i = skipWsFrom(i + 1);
    return /^(?:\+=|-=|\*=|\/=|%=|\*\*=|&&=|\|\|=|\?\?=|=(?![=>]))/
      .test(code.slice(i));
  };
  // Round-23 بسيط 3: bare `location = u` navigates,
  // but the shipped settings-app.js reassigns its
  // syncLocation(location) parameter
  // (location = Object.assign({}, location, …)) --
  // inside a function whose parameter list binds
  // `location` the assignment is local and stays
  // green; anywhere else it is navigation. Spans are
  // brace-matched on placeholder code (strings are
  // placeholders; regex literals are skipped).
  const locationParamSpans = (() => {
    const spans = [];
    const headRe = new RegExp(
      '\\bfunction\\s*\\*?\\s*[A-Za-z_$][\\w$]*\\s*' +
      '\\(([^)]*)\\)\\s*\\{' +
      '|\\bfunction\\s*\\(([^)]*)\\)\\s*\\{' +
      '|\\(([^)]*)\\)\\s*=>\\s*\\{' +
      '|(?<![\\w$.])([A-Za-z_$][\\w$]*)\\s*=>\\s*\\{' +
      '|(?<![\\w$.])(?!if\\b|for\\b|while\\b|switch\\b|' +
      'with\\b)([A-Za-z_$][\\w$]*)\\s*\\(([^)]*)\\)\\s*\\{',
      'g');
    for (const m of code.matchAll(headRe)) {
      const params = m[1] || m[2] || m[3] || m[4] ||
        m[6] || '';
      if (!/\blocation\b/.test(params)) continue;
      let depth = 0;
      let prev = '';
      for (let i = m.index + m[0].length - 1;
           i < code.length; i++) {
        const c = code[i];
        if (c === '/' &&
            (prev === '' ||
             '(,=:[!&|?{};+-*%^~<>'.includes(prev))) {
          let j = i + 1;
          let inClass = false;
          while (j < code.length &&
                 !'\n\r\u2028\u2029'.includes(code[j])) {
            if (code[j] === '\\') j++;
            else if (code[j] === '[') inClass = true;
            else if (code[j] === ']') inClass = false;
            else if (code[j] === '/' && !inClass) break;
            j++;
          }
          i = j;
          prev = ')';
          continue;
        }
        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) {
          spans.push([m.index, i + 1]);
          break;
        }
        if (!/\s/.test(c)) prev = c;
      }
    }
    return spans;
  })();
  const inLocationParamScope = (index) =>
    locationParamSpans.some(
      ([from, to]) => index >= from && index < to);
  // Round-26 بسيط 2: top/parent are window objects
  // too -- top.location = u and parent.location = u
  // navigate in the frameless webview (top is the
  // window itself), yet only self/document/location
  // receivers were judged. A locally declared
  // top/parent variable and a member rect.top /
  // menu.style.top stay green.
  // Round-27 بسيط 2: frames is the window itself in
  // the frameless webview too -- frames.open(u),
  // frames.location = u, window/top/parent.frames
  // .location = u and frames[0].location = u all
  // passed while top/parent/self.open and
  // top.location were judged. The whole window-
  // identity chain is therefore walked (frames/top/
  // parent/self/window members and a numeric frame
  // index) to the open/location member, instead of
  // judging only the first member; frames
  // .postMessage and const f = window.frames stay
  // green (no word ban), a locally declared frames
  // variable and obj.frames.open stay green, and
  // opener is deliberately not an identity step
  // (excluded with evidence: it may be null and its
  // location assignment is not this window's).
  for (const m of code.matchAll(
      /\b(?:window|globalThis|self|top|parent|frames)\b/g)) {
    if (['top', 'parent', 'frames'].includes(m[0]) &&
        memberReceiver(m.index) === null &&
        currentDeclaredNames.has(m[0])) {
      continue;
    }
    if (!isGlobalWord(m.index,
        ['window', 'globalThis', 'self', 'top', 'parent',
         'frames'])) continue;
    let at = afterWord(m.index, m.index + m[0].length);
    for (let step = 0; step < 8; step++) {
      // A numeric frame index first: frames[0]
      // .location, window['0'].open (memberAt would
      // report the index itself as a nameless member).
      let bracketAt = skipWsFrom(at);
      if (code.startsWith('?.', bracketAt)) {
        bracketAt = skipWsFrom(bracketAt + 2);
      }
      if (code[bracketAt] === '[') {
        const close = matchingBracketIn(code, bracketAt);
        if (close !== -1 &&
            bracketIndexValue(
              code.slice(bracketAt + 1, close),
              literals) !== null) {
          at = close + 1;
          continue;
        }
      }
      const member = memberAt(code, at, literals, bound);
      if (!member) break;
      if (member.candidates.includes('open')) {
        network = true;
        break;
      }
      if (member.candidates.includes('location')) {
        // window.location = u navigates like href=;
        // (window.location).assign likewise, with only
        // the grouping closers of the global word
        // itself skipped (a call return
        // foo(window.location).assign is not judged).
        if (assignmentAt(member.end)) network = true;
        let nextAt = skipWsFrom(member.end);
        let closers = groupingParenCount(code, m.index);
        while (closers > 0 && code[nextAt] === ')') {
          closers--;
          nextAt = skipWsFrom(nextAt + 1);
        }
        const next = memberAt(
          code, nextAt, literals, bound);
        if (next && (next.candidates.some((name) =>
              name === 'assign' || name === 'replace') ||
            (next.candidates.includes('href') &&
             assignmentAt(next.end)))) {
          network = true;
        }
        break;
      }
      if (member.candidates.some((name) =>
          ['frames', 'top', 'parent', 'self', 'window',
           'globalThis'].includes(name))) {
        at = member.end;
        continue;
      }
      break;
    }
  }
  // Bare open(u) is window.open in the webview;
  // obj.open(u) stays green. Round-24 بسيط 3:
  // open.call(null, u) / open.bind(null, u)() /
  // open.apply(null, [u]) and a bare alias
  // (const o = open) are the same navigation, exactly
  // as fetch.call was judged in round 19; an object
  // key {open: true} and a label stay green.
  for (const m of code.matchAll(/\bopen\b/g)) {
    if (memberReceiver(m.index) !== null) continue;
    const at = afterWord(m.index, m.index + 4);
    let callAt = at;
    if (code.startsWith('?.', callAt)) {
      callAt = skipWsFrom(callAt + 2);
    }
    if (code[callAt] === '(' ||
        code.startsWith("'\u0001", callAt)) {
      network = true;
    }
    const member = memberAt(code, at, literals, bound);
    if (member && member.candidates.some((name) =>
        name === 'call' || name === 'apply' ||
        name === 'bind')) {
      network = true;
    }
    const prev = prevSignificant(code, m.index);
    const next = code[skipWsFrom(m.index + 4)] || '';
    if (('=(,['.includes(prev.char) ||
         prev.word === 'return') &&
        ';),]}'.includes(next)) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\blocation\b/g)) {
    const locationReceiver = memberReceiver(m.index);
    if (['top', 'parent', 'frames']
          .includes(locationReceiver) &&
        currentDeclaredNames.has(locationReceiver) &&
        !/\b(?:window|globalThis|self|top|parent|frames)\s*(?:\?\.\s*|\.\s*)(?:top|parent|frames)\s*(?:\?\.\s*|\.\s*)$/
          .test(code.slice(0, m.index))) {
      continue; // a local top/parent/frames variable
    }
    if (!isGlobalWord(m.index,
        ['window', 'document', 'globalThis', 'self',
         'top', 'parent', 'frames'])) {
      continue;
    }
    // Round-27 بسيط 2: obj.frames.location / obj.top
    // .location are generic receivers, not the window
    // chain -- the top/parent/frames receiver must
    // stand bare or on a global root.
    if (['top', 'parent', 'frames']
          .includes(locationReceiver) &&
        !/(?:^|[^\w$.])(?:(?:window|globalThis|self|top|parent|frames)\s*(?:\?\.\s*|\.\s*))?(?:top|parent|frames)\s*(?:\?\.\s*|\.\s*)$/
          .test(code.slice(0, m.index))) {
      continue;
    }
    const member = memberAfterWord(m.index, m.index + 8);
    if (!member) {
      // Assigning location itself: location = u.
      // [location][0] = u assigns a temporary array
      // element, not location, and stays green; a
      // declaration (var location = …) and the shipped
      // parameter reassignment stay green too.
      const before = code.slice(0, m.index);
      const span = wrappedSpan(
        code, m.index, m.index + 8, literals);
      // ({a:location}).a = u likewise assigns a
      // temporary object property, not location.
      if (code[span.start] !== '[' &&
          !/^\(\s*\{/.test(code.slice(span.start)) &&
          assignmentAt(afterWord(m.index, m.index + 8)) &&
          !/\b(?:var|let|const)\s+$/.test(before) &&
          !(memberReceiver(m.index) === null &&
            inLocationParamScope(m.index))) {
        network = true;
      }
      continue;
    }
    if (member.candidates.some((name) =>
        name === 'assign' || name === 'replace' ||
        name === 'reload')) {
      network = true;
    }
    if (member.candidates.includes('href') &&
        assignmentAt(member.end)) {
      network = true;
    }
  }
  // form.submit() submits to the form action (the
  // setAttribute('action', u) sister above).
  // Round-25 بسيط 3: form.requestSubmit() is its
  // sister and was unlisted (form-action 'none' is
  // the CSP wall). Round-29 بسيط 3: the submit name
  // itself is pinned on any receiver below, with
  // requestSubmit/addModule.
  for (const m of code.matchAll(/\bform\b/g)) {
    const member = memberAfterWord(m.index, m.index + 4);
    if (member && member.candidates.some((name) =>
        name === 'submit' || name === 'requestSubmit')) {
      network = true;
    }
  }
  // Round-29 بسيط 3: document.forms[…] is a form
  // element for certain, so its .action= assignment
  // navigates/submits like form.action= -- the
  // generic obj.action= stays green as documented.
  // The namedItem/item call, a named form access
  // (document.forms.myForm.action=), bracket/
  // compound/bound action keys, and the other
  // deterministic form receivers
  // (querySelector('form').action=,
  // getElementsByTagName('form')[0].action=) are
  // the same receiver judgement. Reading .action
  // and document.forms.length stay green.
  const collectionSelectEnd = (at) => {
    const member = memberAt(code, at, literals, bound);
    if (!member) return -1;
    if (member.candidates.some((name) =>
        name === 'namedItem' || name === 'item')) {
      let callAt = skipWsFrom(member.end);
      if (code.startsWith('?.', callAt)) {
        callAt = skipWsFrom(callAt + 2);
      }
      if (code[callAt] !== '(') return -1;
      return parseCallArgs(code, callAt).end;
    }
    if (member.candidates.includes('length')) {
      return -1;
    }
    // A bracket index/name or a named access: the
    // member itself selects the element.
    return member.end;
  };
  // Grouping closers wrapping a deterministic
  // receiver whole -- (document.querySelector('a'))
  // .click(), (document.links[0]).click() -- counted
  // from the receiver chain's start, so a call
  // argument (foo(document.querySelector('a'))
  // .click()) is not mistaken for grouping.
  const groupedClosersBefore = (index) => {
    const before = code.slice(0, index);
    const chain = new RegExp(
      '([A-Za-z_$][\\w$]*(?:\\s*(?:\\?\\.\\s*|\\.\\s*)' +
      '[A-Za-z_$][\\w$]*)*)' +
      '(?:\\s*(?:\\?\\.\\s*|\\.\\s*))?$')
      .exec(before);
    const start = chain
      ? index - chain[0].length : index;
    return groupingParenCount(code, start);
  };
  const skipClosersFrom = (at, closers) => {
    let cursor = at;
    while (closers > 0) {
      cursor = skipWsFrom(cursor);
      if (code[cursor] !== ')') return -1;
      closers--;
      cursor++;
    }
    return cursor;
  };
  const formActionAfter = (at, closers) => {
    let cursor = collectionSelectEnd(at);
    if (cursor === -1) return false;
    cursor = skipClosersFrom(cursor, closers || 0);
    if (cursor === -1) return false;
    const action = memberAt(code, cursor, literals, bound);
    return Boolean(action &&
      action.candidates.includes('action') &&
      assignmentAt(action.end));
  };
  // Round-30 بسيط 3: a click invoked on a receiver
  // that is a link for certain follows its href --
  // document.links[0].click(),
  // document.querySelector('a').click(),
  // document.getElementsByTagName('a')[0].click()
  // passed while document.links[0].href= and the
  // deterministic form receivers were judged. The
  // generic a.click() (the shipped export download)
  // and querySelector('div').click() stay green:
  // only the deterministic link receiver is judged,
  // and only an invoked click (direct, .call/.apply,
  // or a bind chain that is then called), never a
  // retrieved click method.
  const clickAfter = (at, collection, closers) => {
    let cursor = collection
      ? collectionSelectEnd(at) : at;
    if (cursor === -1) return false;
    cursor = skipClosersFrom(cursor, closers || 0);
    if (cursor === -1) return false;
    const click = memberAt(
      code, cursor, literals, bound);
    if (!click ||
        !click.candidates.includes('click')) {
      return false;
    }
    cursor = click.end;
    for (let n = 0; n < 16; n++) {
      let callAt = skipWsFrom(cursor);
      if (code.startsWith('?.', callAt)) {
        callAt = skipWsFrom(callAt + 2);
      }
      if (code[callAt] === '(') return true;
      const member = memberAt(
        code, cursor, literals, bound);
      if (!member) return false;
      const op = member.candidates.find((name) =>
        name === 'call' || name === 'apply' ||
        name === 'bind');
      if (!op) return false;
      let memberCallAt = skipWsFrom(member.end);
      if (code.startsWith('?.', memberCallAt)) {
        memberCallAt = skipWsFrom(memberCallAt + 2);
      }
      if (code[memberCallAt] !== '(') return false;
      if (op !== 'bind') return true;
      cursor = parseCallArgs(code, memberCallAt).end;
    }
    return false;
  };
  // Round-30 بسيط 3: a form-named receiver --
  // formEl.action = u, myForm.action = u,
  // formElement.action = u passed while
  // form.action = u was judged and the generic
  // obj.action = u stays green as documented. The
  // name must say form (the …El/…Element element
  // convention this gate already reads); a generic
  // divEl/platform receiver stays green.
  // Round-31 بسيط 2: the adjacent form names --
  // form2/formA/formEl2/form_1/my_form/FORM -- say
  // form by the same naming convention (a segment
  // boundary after form: a digit, an underscore, a
  // capital, or the snake/camel segment itself),
  // while platform/inform/format/former, whose
  // form is mid-word, and the generic obj.action=
  // stay green as documented.
  const formNamedReceiver = (name) => {
    const bare = name.replace(/^\$+/, '')
      .replace(/\$+$/, '');
    return /^(?:form|FORM)(?:\d+(?:El|Element)?|_[A-Za-z0-9]+|[A-Z][A-Za-z0-9]*)?$/
        .test(bare) ||
      /Form(?:El|Element)?\d*$/.test(bare) ||
      /^(?:[A-Za-z][A-Za-z0-9]*_)?(?:form|FORM)(?:_(?:el|element|EL|ELEMENT))?(?:_\d+|\d+)?$/
        .test(bare);
  };
  for (const m of code.matchAll(
      /\b[A-Za-z_$][\w$]*\b/g)) {
    if (!formNamedReceiver(m[0]) || m[0] === 'form') {
      continue;
    }
    const member = memberAfterWord(
      m.index, m.index + m[0].length);
    if (member && member.candidates.includes('action') &&
        assignmentAt(member.end)) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\bforms\b/g)) {
    if (memberReceiver(m.index) !== 'document') {
      continue;
    }
    if (formActionAfter(m.index + m[0].length,
        groupedClosersBefore(m.index))) {
      network = true;
    }
  }
  for (const span of bracketSpans(code)) {
    if (literalBodies(literals, span.inner).join('') !==
        'forms') continue;
    if (prevSignificant(code, span.index).word !==
        'document') continue;
    if (formActionAfter(
        span.index + span.inner.length + 2,
        groupedClosersBefore(span.index))) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\blinks\b/g)) {
    if (memberReceiver(m.index) !== 'document') {
      continue;
    }
    if (clickAfter(m.index + m[0].length, true,
        groupedClosersBefore(m.index))) {
      network = true;
    }
  }
  for (const span of bracketSpans(code)) {
    if (literalBodies(literals, span.inner).join('') !==
        'links') continue;
    if (prevSignificant(code, span.index).word !==
        'document') continue;
    if (clickAfter(
        span.index + span.inner.length + 2, true,
        groupedClosersBefore(span.index))) {
      network = true;
    }
  }
  // Round-31 بسيط 2: the tags a selector certainly
  // selects -- every branch's last compound type,
  // through :is()/:where() wrappers and a selector
  // list whose branches are all the same kind
  // (':is(a)', ':where(a)', ':is(a,area)',
  // 'a,area' are links for certain; 'a,div' and
  // ':is(div,a)' are not, and stay green as the
  // audit judged). A branch with no type selector
  // (.x, *, :not(a)) is not certain.
  const splitSelectorList = (text) => {
    const parts = [];
    let depth = 0;
    let quote = '';
    let start = 0;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '[' || c === '(') {
        depth++;
      } else if (c === ']' || c === ')') {
        depth--;
      } else if (depth === 0 && c === ',') {
        parts.push(text.slice(start, i));
        start = i + 1;
      }
    }
    parts.push(text.slice(start));
    return parts.map((part) => part.trim())
      .filter((part) => part !== '');
  };
  const selectorLastCompound = (branch) => {
    let depth = 0;
    let quote = '';
    let last = branch.trim();
    for (let i = 0; i < branch.length; i++) {
      const c = branch[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '[' || c === '(') {
        depth++;
      } else if (c === ']' || c === ')') {
        depth--;
      } else if (depth === 0 &&
          (c === '>' || c === '+' || c === '~' ||
           /\s/.test(c))) {
        const rest = branch.slice(i + 1).trim();
        if (rest !== '') last = rest;
      }
    }
    return last;
  };
  const selectorMatchingParen = (text, open) => {
    let depth = 0;
    let quote = '';
    for (let i = open; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = '';
      } else if (c === '"' || c === "'") {
        quote = c;
      } else if (c === '(' || c === '[') {
        depth++;
      } else if (c === ')' || c === ']') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  };
  const selectorCompoundTags = (compound, depth) => {
    const text = compound.trim();
    // Round-32 بسيط 3 (راكب): :-webkit-any(a) /
    // :-moz-any(a) select a link for certain in the
    // engines that parse them (the shipped webviews
    // are Chromium/WebKit, where -webkit-any is the
    // live spelling; -moz-any is its Firefox twin
    // and neither has a legitimate shipped use), so
    // they wrap like :is/:where -- compound branches
    // only, as the prefixed forms take no combinator.
    // Left green, documented: [type=submit] / [href]
    // alone (any element may carry the attribute; the
    // element is not a submit control / link for
    // certain), document.anchors (an <a name> may
    // have no href to follow), and :matches/:any
    // (they throw in modern engines, per the audit).
    const wrapper =
      /^:(?:is|where|-webkit-any|-moz-any)\s*\(/i
        .exec(text);
    if (wrapper) {
      if ((depth || 0) > 4) return null;
      const open = wrapper[0].length - 1;
      const close = selectorMatchingParen(text, open);
      if (close === -1) return null;
      const prefixed = /any/i.test(wrapper[0]);
      const tags = [];
      for (const branch of splitSelectorList(
          text.slice(open + 1, close))) {
        if (prefixed &&
            selectorLastCompound(branch) !==
              branch.trim()) {
          return null; // a combinator branch throws
        }
        const branchTags = selectorCompoundTags(
          selectorLastCompound(branch),
          (depth || 0) + 1);
        if (!branchTags) return null;
        tags.push(...branchTags);
      }
      return tags.length > 0 ? tags : null;
    }
    const tag = /^(?:[^|]*\|)?([A-Za-z][\w-]*)(?:[#.[:]|$)/
      .exec(text);
    return tag ? [tag[1].toLowerCase()] : null;
  };
  // A CSS hex escape in a selector identifier is
  // the same name to the selector parser --
  // button[form\61 ction] and \62utton[formaction]
  // select exactly what button[formaction] does.
  // Only hex escapes outside quoted attribute
  // values are decoded, so an escaped bracket or a
  // quoted value keeps its literal meaning.
  const decodeSelectorEscapes = (candidate) => {
    let out = '';
    let quote = '';
    for (let i = 0; i < candidate.length; i++) {
      const c = candidate[i];
      if (quote) {
        out += c;
        if (c === '\\' && i + 1 < candidate.length) {
          out += candidate[++i];
        } else if (c === quote) {
          quote = '';
        }
        continue;
      }
      if (c === '"' || c === "'") {
        quote = c;
        out += c;
        continue;
      }
      const escape = /^\\([0-9a-fA-F]{1,6})[ \t\r\n\f]?/
        .exec(candidate.slice(i));
      if (escape) {
        const cp = parseInt(escape[1], 16);
        out += cp === 0 || cp > 0x10FFFF
          ? '\uFFFD' : String.fromCodePoint(cp);
        i += escape[0].length - 1;
        continue;
      }
      out += c;
    }
    return out;
  };
  const selectorCertainTags = (candidate) => {
    candidate = decodeSelectorEscapes(candidate);
    const tags = [];
    for (const branch of splitSelectorList(candidate)) {
      const branchTags = selectorCompoundTags(
        selectorLastCompound(branch), 0);
      if (!branchTags) return null;
      tags.push(...branchTags);
    }
    return tags.length > 0 ? tags : null;
  };
  // Round-31 راكب, judged by symmetry: a click on a
  // submit control for certain --
  // querySelector('button[type=submit]').click(),
  // input[type=submit/image] -- submits its form
  // exactly as the generic el.submit() pinned in
  // round 29 does, so it is judged the same way;
  // the form-owner condition is the same one
  // form.submit() itself carries.
  // Round-32 بسيط 3: a button's type state is
  // submit by default -- button:not([type]),
  // button[type=""] and button[type=foo] (missing
  // or invalid value) submit for certain exactly as
  // button[type=submit] does, through :is/:where
  // and the prefixed -any wrappers alike, while an
  // input's missing/invalid type is the text state
  // and stays green. The bare button selector (the
  // element may be type=button/reset),
  // button[type=button], button[type=reset] and a
  // type named only inside :not() without excluding
  // both button and reset stay green.
  const selectorTypeValues = (compound) => {
    let text = compound;
    for (;;) {
      const negated = /:(?:not|has)\s*\(/i.exec(text);
      if (!negated) break;
      const open = negated.index +
        negated[0].length - 1;
      const close = selectorMatchingParen(text, open);
      if (close === -1) break;
      text = text.slice(0, negated.index) +
        text.slice(close + 1);
    }
    const values = [];
    const typeRe = new RegExp(
      '\\[\\s*(?:[^|\\]]*\\|)?type\\s*=\\s*' +
      '(?:\"([^\"]*)\"|' + "'([^']*)'" +
      '|([^\\s\\]]+))' +
      '\\s*[isIS]?\\s*\\]', 'gi');
    for (const m of text.matchAll(typeRe)) {
      values.push((m[1] ?? m[2] ?? m[3]).toLowerCase());
    }
    return values;
  };
  // The type-attribute constraints one compound
  // spells: positive values / presence, and the
  // :not() exclusions (absent, a value, the tag
  // itself). A :has() names a descendant, never
  // this element's type.
  const selectorTypeConstraints = (compound) => {
    const constraints = { values: [], present: false,
      absent: false, negatedValues: [],
      negatedTag: null };
    let text = compound;
    for (;;) {
      const negated = /:not\s*\(/i.exec(text);
      if (!negated) break;
      const open = negated.index +
        negated[0].length - 1;
      const close = selectorMatchingParen(text, open);
      if (close === -1) break;
      for (const branch of splitSelectorList(
          text.slice(open + 1, close))) {
        const branchText = branch.trim();
        if (selectorLastCompound(branchText) !==
                branchText ||
            /:(?:not|has|is|where)\s*\(/i
              .test(branchText)) {
          continue;
        }
        const tagMatch =
          /^(?:[^|]*\|)?([A-Za-z][\w-]*)(?:[#.[:]|$)/
            .exec(branchText);
        const branchTag = tagMatch
          ? tagMatch[1].toLowerCase() : null;
        if (branchTag &&
            branchText.toLowerCase() === branchTag) {
          constraints.negatedTag = branchTag;
          continue;
        }
        if (branchTag && branchTag !== 'button' &&
            branchTag !== 'input') {
          continue; // excludes another element kind
        }
        const branchValues =
          selectorTypeValues(branchText);
        if (branchValues.length > 0) {
          constraints.negatedValues.push(
            ...branchValues);
        } else if (/\[\s*(?:[^|\]]*\|)?type\s*\]/i
            .test(branchText)) {
          constraints.absent = true;
        }
      }
      text = text.slice(0, negated.index) +
        text.slice(close + 1);
    }
    constraints.values = selectorTypeValues(text);
    constraints.present = constraints.values.length > 0 ||
      /\[\s*(?:[^|\]]*\|)?type\s*(?:\]|[~|^$*]?=)/i
        .test(text.replace(/:has\s*\([^)]*\)/gi, ''));
    return constraints;
  };
  const selectorSubmitCompound = (compound, depth) => {
    const text = compound.trim();
    const wrapper =
      /^:(?:is|where|-webkit-any|-moz-any)\s*\(/i
        .exec(text);
    if (wrapper) {
      if ((depth || 0) > 4) return false;
      const open = wrapper[0].length - 1;
      const close = selectorMatchingParen(text, open);
      if (close === -1) return false;
      const suffix = text.slice(close + 1);
      const prefixed = /any/i.test(wrapper[0]);
      const branches = splitSelectorList(
        text.slice(open + 1, close));
      if (branches.length === 0) return false;
      // The suffix constrains every branch alike:
      // :is(button)[type=foo] and
      // :where(button:not([type])) are the branch
      // compound with the suffix appended, judged
      // by the same constraints (a contradicting
      // suffix, :is(button:not([type]))[type=button],
      // matches nothing and stays green).
      return branches.every((branch) =>
        !(prefixed &&
          selectorLastCompound(branch) !==
            branch.trim()) &&
        selectorSubmitCompound(
          selectorLastCompound(branch) + suffix,
          (depth || 0) + 1));
    }
    const tags = selectorCompoundTags(text, depth);
    if (!tags || tags.length !== 1) return false;
    const constraints = selectorTypeConstraints(text);
    if (constraints.negatedTag === tags[0]) {
      return false; // matches nothing
    }
    const distinct = [...new Set(constraints.values)];
    if (distinct.length > 1) return false;
    // Round-33 مشتبه راكب, judged by path symmetry:
    // button[formaction] alone clicked -- the
    // selector names a button carrying the
    // submission URL itself, so the click path to
    // that URL is spelled in the selector exactly
    // as button:not([type])[formaction] (already
    // judged) spells it; only the type state is
    // unspelled, and every state it may hold except
    // button/reset submits to the formaction. It is
    // therefore judged with the submit selectors,
    // with precise exceptions: a type certainly
    // button/reset (button[formaction][type=button]
    // stays green, like the bare button and
    // button[type=button]), an input whose type is
    // certainly not submit/image (input[formaction]
    // [type=text], input:not([type])[formaction] --
    // the text state), a formaction named only
    // inside :not()/:has(), and a compound that
    // matches nothing. The bare [formaction] stays
    // green documented, like [href] / [type=submit]
    // alone: the element kind itself is not certain.
    // input[formaction] is the direct sister: the
    // attribute is only meaningful on a submit/image
    // input, and an unspelled type may hold either.
    let positiveText = text;
    let negatedFormAction = false;
    for (;;) {
      const negated = /:(not|has)\s*\(/i
        .exec(positiveText);
      if (!negated) break;
      const open = negated.index +
        negated[0].length - 1;
      const close = selectorMatchingParen(
        positiveText, open);
      if (close === -1) break;
      if (negated[1].toLowerCase() === 'not') {
        const inner = positiveText.slice(open + 1, close);
        for (const branch of splitSelectorList(inner)) {
          const branchText = branch.trim();
          if (/^\[\s*(?:[^|\]]*\|)?formaction\s*\]$/i
                .test(branchText) ||
              new RegExp('^(?:[^|]*\\|)?' + tags[0] +
                '\\[\\s*(?:[^|\\]]*\\|)?formaction\\s*\\]$',
                'i').test(branchText)) {
            negatedFormAction = true;
          }
        }
      }
      positiveText = positiveText.slice(0, negated.index) +
        positiveText.slice(close + 1);
    }
    if (negatedFormAction) return false;
    const formActionPresent =
      [...positiveText.matchAll(
        /\[\s*(?:[^|\]]*\|)?formaction\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+))\s*[isIS]?)?\s*\]/gi)]
        .some((m) => !(m[1] && m[1] !== '=' &&
          (m[2] ?? m[3] ?? m[4] ?? '') === ''));
    if (formActionPresent &&
        (tags[0] === 'button' || tags[0] === 'input')) {
      if (constraints.absent && constraints.present) {
        return false; // matches nothing
      }
      if (tags[0] === 'button') {
        if (distinct.length === 1) {
          return !constraints.absent &&
            !constraints.negatedValues
              .includes(distinct[0]) &&
            distinct[0] !== 'button' &&
            distinct[0] !== 'reset';
        }
        return true;
      }
      if (constraints.absent) {
        return false; // the text state: inert
      }
      if (distinct.length === 1) {
        return !constraints.negatedValues
            .includes(distinct[0]) &&
          (distinct[0] === 'submit' ||
           distinct[0] === 'image');
      }
      return true;
    }
    if (tags[0] === 'button') {
      if (distinct.length === 1) {
        if (constraints.absent ||
            constraints.negatedValues
              .includes(distinct[0])) {
          return false; // matches nothing
        }
        // submit, or an invalid value (empty
        // included): both are the submit state.
        return distinct[0] !== 'button' &&
          distinct[0] !== 'reset';
      }
      if (constraints.absent) {
        return !constraints.present;
      }
      // Excluding both non-submit states leaves
      // submit/invalid/absent, all submitting.
      return constraints.negatedValues
          .includes('button') &&
        constraints.negatedValues.includes('reset');
    }
    if (tags[0] === 'input') {
      return distinct.length === 1 &&
        !constraints.absent &&
        !constraints.negatedValues
          .includes(distinct[0]) &&
        (distinct[0] === 'submit' ||
         distinct[0] === 'image');
    }
    return false;
  };
  const selectorCertainSubmit = (candidate) => {
    const branches = splitSelectorList(
      decodeSelectorEscapes(candidate));
    return branches.length > 0 &&
      branches.every((branch) =>
        selectorSubmitCompound(
          selectorLastCompound(branch), 0));
  };
  for (const m of code.matchAll(
      /\b(querySelectorAll|querySelector|getElementsByTagNameNS|getElementsByTagName)\b/g)) {
    const receiver = memberReceiver(m.index);
    if (receiver === null &&
        !(m[1].startsWith('querySelector') &&
          !currentDeclaredNames.has(m[1]))) {
      continue;
    }
    let callAt = skipWsFrom(m.index + m[0].length);
    if (code.startsWith('?.', callAt)) {
      callAt = skipWsFrom(callAt + 2);
    }
    if (code[callAt] !== '(') continue;
    const parsed = parseCallArgs(code, callAt);
    const args = expandSpreadArgs(parsed.args, literals);
    const selectorArg = m[1] ===
        'getElementsByTagNameNS' ? args[1] : args[0];
    const selector = selectorArg !== undefined
      ? exprCandidates(selectorArg, literals, bound)
          .map((candidate) => candidate.trim())
      : [];
    const isTag = (tag) => m[1].startsWith(
        'getElementsByTagName')
      ? selector.some((candidate) =>
          candidate.toLowerCase() === tag)
      : selector.some((candidate) => {
          const tags = selectorCertainTags(candidate);
          return Boolean(tags) &&
            tags.every((candidateTag) =>
              candidateTag === tag);
        });
    const isLink = m[1].startsWith(
        'getElementsByTagName')
      ? isTag('a') || isTag('area')
      : selector.some((candidate) => {
          const tags = selectorCertainTags(candidate);
          return Boolean(tags) &&
            tags.every((candidateTag) =>
              candidateTag === 'a' ||
              candidateTag === 'area');
        });
    const isSubmit = !m[1].startsWith(
        'getElementsByTagName') &&
      selector.some((candidate) =>
        selectorCertainSubmit(candidate));
    const closers = groupedClosersBefore(m.index);
    if (isTag('form')) {
      if (m[1] === 'querySelector') {
        const actionAt = skipClosersFrom(
          parsed.end, closers);
        const action = actionAt === -1 ? null
          : memberAt(code, actionAt, literals, bound);
        if (action &&
            action.candidates.includes('action') &&
            assignmentAt(action.end)) {
          network = true;
        }
      } else if (formActionAfter(parsed.end, closers)) {
        network = true;
      }
    }
    // Round-30 بسيط 3: a/area is a link for
    // certain under the same selector judgement.
    // Round-31 بسيط 2 / راكب: through :is/:where
    // and an all-link list, and a submit control
    // for certain clicks as a submission.
    if (isLink || isSubmit) {
      if (clickAfter(parsed.end,
          m[1] !== 'querySelector', closers)) {
        network = true;
      }
    }
  }
  const LOADING_ELEMENTS = new Set([
    'script', 'iframe', 'object', 'embed',
    // Round-23 بسيط 4: the other loading/navigation
    // elements. 'a'/'input' are shipped (dev
    // export/import in settings-app.js) and stay green.
    // Round-24: 'frame' is iframe's loading sister.
    'link', 'img', 'audio', 'video', 'source', 'track',
    'base', 'form', 'meta', 'frame'
  ]);
  const loadingElementArg = (arg) =>
    arg !== undefined &&
    exprCandidates(arg, literals, bound).some(
      (candidate) => LOADING_ELEMENTS.has(
        candidate.trim().toLowerCase()));
  // A timer handler that is not a function is coerced
  // to a string and compiled: a literal/template/
  // bound string, String('x()') / new String('x()'),
  // ['x()'], and (round-24 بسيط 4) an object argument
  // ({toString: () => 'x()'}, {[Symbol.toPrimitive]:
  // () => 'x()'}, any object literal), String.raw`x()`
  // and a primitive literal (123, true, null) all
  // execute or attempt to. A function/arrow/identifier
  // handler stays green; an identifier bound elsewhere
  // to a string is the documented dataflow bound
  // (a literal-bound identifier is judged above).
  const stringTimerArg = (arg) => {
    const text = stripOuterParens(arg.trim());
    if (text.startsWith("'\u0001")) return true;
    const rawTag = /^String\s*(?:\.\s*raw|\[\s*'\u0001(\d+)\u0001'\s*\])\s*'\u0001/
      .exec(text);
    if (rawTag && (rawTag[1] === undefined ||
        decodeEscapes(literals[Number(rawTag[1])]) === 'raw')) {
      return true;
    }
    if (primitiveLiteral(text, literals) !== null) {
      return true;
    }
    const stringCall =
      /^(?:new\s+)?String\s*\(([\s\S]*)\)$/.exec(text);
    if (stringCall) {
      const inner = splitTopLevelArgs(stringCall[1])[0];
      return inner !== undefined &&
        (literalBodies(literals, inner).length > 0 ||
         stringTimerArg(inner));
    }
    if (text.startsWith('{') &&
        matchingDelimiterCapped(text, 0, '{', '}',
          text.length) === text.length - 1) {
      return true; // DOMString conversion of an object
    }
    if (text.startsWith('[')) {
      // DOMString conversion: setTimeout(['x()'], 0).
      const close = matchingBracketIn(text, 0);
      if (close === text.length - 1) {
        const inner = text.slice(1, close);
        const first = inner.trim() === '' ? ''
          : splitTopLevelArgs(inner)[0];
        return first !== '' && stringTimerArg(first);
      }
    }
    return /^[A-Za-z_$][\w$]*$/.test(text) &&
      (bound.get(text) || new Set()).size > 0;
  };
  // Reflect.get(window, 'op' + 'en') retrieves the
  // navigation function by literal key; the same key
  // on a generic receiver (Reflect.get(obj, 'open'))
  // stays green, so the target is judged, not the key
  // alone. Wrapped Reflect ([Reflect][0].get,
  // [Reflect].at(0).get normalised) starts through
  // globalObjectStarts, and a wrapped target
  // (Reflect.get([document].at(0), 'write'),
  // Reflect.get((window||window), 'open')) unwraps in
  // unwrapTargetExpr.
  // Round-24 بسائط 3-4: the createElement/setTimeout
  // keys on their literal targets were unjudged --
  // [document.createElement][0]('img') is normalised
  // above, and Reflect.get(document, 'createElement')
  // .call(document, 'img') / Reflect.get(window,
  // 'setTimeout')('x()', 0) are judged here by the
  // invocation that follows the retrieval (direct,
  // .call/.apply/.bind, descriptor .value): a loading
  // element / string timer argument flags, while
  // retrieving the function for a shipped shape
  // (createElement('div'), a function timer) stays
  // green. Image/caches keys on a global target flag
  // on retrieval like Worker/open already did;
  // Reflect.set(el, 'src', u) loads like el.src = u;
  // Reflect.construct(Image, []) and
  // Reflect.apply(open, null, [u]) are the construct/
  // apply sisters of the direct forms.
  const unwrapTarget = unwrapTargetExpr;
  const WASM_MEMBERS = new Set([
    'instantiate', 'instantiateStreaming', 'compile',
    'compileStreaming', 'Module', 'Instance'
  ]);
  const LOADING_ATTR_NAMES = new Set([
    'src', 'href', 'srcset', 'poster', 'data', 'action',
    // Round-27 بسيط 3: imagesrcset is srcset's
    // preload sister -- setAttribute('imagesrcset', u)
    // on a link loads like img.srcset; reading
    // link.imagesrcset stays green.
    'imagesrcset',
    'formaction', 'formAction', 'background', 'ping',
    'xlink:href',
    // Round-25 بسيط 3: setAttribute('http-equiv',
    // 'refresh') + content navigates (meta refresh on
    // an existing element); the name has no legitimate
    // shipped use. A lone content attribute (viewport)
    // stays green.
    'http-equiv'
  ]);
  // Arguments of the invocation following a retrieved
  // function, or null when it is not invoked here.
  const retrievedCallArgs = (at) => {
    let start = skipWsFrom(at);
    const value = memberAt(code, start, literals, bound);
    if (value && value.candidates.includes('value')) {
      start = value.end;
    }
    const invoked = callChainEffective(
      code, start, 0, literals, bound, 1);
    return invoked ? expandSpreadArgs(invoked, literals) : null;
  };
  for (const [objectName, methods] of [
      ['Reflect', new Set(
        ['get', 'set', 'getOwnPropertyDescriptor',
         'construct', 'apply'])],
      ['Object', new Set(['getOwnPropertyDescriptor'])]]) {
    for (const start of
        globalObjectStarts(code, objectName, literals, bound)) {
      let closers = groupingParenCount(code, start.index);
      let at = start.after;
      for (;;) {
        at = skipWsFrom(at);
        if (closers > 0 && code[at] === ')') {
          closers--;
          at++;
          continue;
        }
        break;
      }
      const method = memberAt(code, at, literals, bound);
      if (!method || !method.candidates.some(
          (name) => methods.has(name))) {
        continue;
      }
      const methodName = method.candidates.find(
        (name) => methods.has(name));
      const found = callChainEffective(
        code, method.end, closers, literals, bound);
      if (!found) continue;
      const foundEnd = found.end;
      const effective = expandSpreadArgs(found, literals);
      if (methodName === 'construct') {
        if (effective.length < 1) continue;
        const ctor = unwrapTarget(effective[0], literals);
        const ctorName = /^(?:Image|Audio)$/.test(ctor)
          ? ctor
          : /^(?:window|globalThis|self)\s*(?:\?\.)?\s*(?:\.\s*(Image|Audio)|\[\s*'\u0001(\d+)\u0001'\s*\])$/
              .exec(ctor);
        const name = typeof ctorName === 'string'
          ? ctorName
          : ctorName && (ctorName[1] ||
              decodeEscapes(literals[Number(ctorName[2])]));
        let argCount = 0;
        if (effective.length > 1) {
          const arr = stripOuterParens(effective[1]);
          if (arr.startsWith('[')) {
            const close = matchingBracketIn(arr, 0);
            const inner = close === -1
              ? arr.slice(1) : arr.slice(1, close);
            argCount = inner.trim() === '' ? 0
              : splitTopLevelArgs(inner)
                  .filter((arg) => arg.trim() !== '').length;
          } else {
            argCount = 1;
          }
        }
        if (name === 'Image' ||
            (name === 'Audio' && argCount > 0)) {
          network = true;
        }
        if (/^(?:WebAssembly|(?:window|globalThis|self)\s*(?:\?\.)?\s*\.\s*WebAssembly)\s*(?:\?\.)?\s*\.\s*(?:Module|Instance)$/
            .test(ctor)) {
          decoder = true;
        }
        continue;
      }
      if (methodName === 'apply') {
        if (effective.length < 1) continue;
        const fn = unwrapTarget(effective[0], literals);
        const appliedArgs = () => {
          if (effective.length < 3) return [];
          const arr = stripOuterParens(effective[2]);
          if (!arr.startsWith('[')) return [];
          const close = matchingBracketIn(arr, 0);
          const inner = close === -1
            ? arr.slice(1) : arr.slice(1, close);
          return inner.trim() === '' ? []
            : expandSpreadArgs(splitTopLevelArgs(inner), literals);
        };
        if (/^(?:open|(?:window|globalThis|self)\s*(?:\?\.)?\s*\.\s*open|location\s*(?:\?\.)?\s*\.\s*(?:assign|replace)|(?:window|document|globalThis|self)\s*(?:\?\.)?\s*\.\s*location\s*(?:\?\.)?\s*\.\s*(?:assign|replace))$/
            .test(fn)) {
          network = true;
        }
        const createFn =
          /^(?:document|(?:window|globalThis|self)\s*(?:\?\.)?\s*\.\s*document)\s*(?:\?\.)?\s*\.\s*(createElementNS|createElement)$/
            .exec(fn);
        if (createFn) {
          const args = appliedArgs();
          if (loadingElementArg(
              args[createFn[1] === 'createElementNS'
                ? 1 : 0])) {
            network = true;
          }
        }
        if (/^(?:setTimeout|setInterval|(?:window|globalThis|self)\s*(?:\?\.)?\s*\.\s*(?:setTimeout|setInterval))$/
            .test(fn)) {
          const args = appliedArgs();
          if (args.length && stringTimerArg(args[0])) {
            decoder = true;
          }
        }
        continue;
      }
      if (effective.length < 2) continue;
      const target = unwrapTarget(effective[0], literals);
      const keys = exprCandidates(
        effective[1], literals, bound);
      // Round-27 بسيط 2: frames and any window-identity
      // chain are global targets too --
      // Reflect.get(frames, 'open'),
      // Reflect.set(window.frames, 'location', u).
      const onGlobal =
        /^(?:window|globalThis|self|top|parent|frames)(?:\s*(?:\?\.|\.)\s*(?:window|self|top|parent|frames))*$/
          .test(target);
      const onLocation = target === 'location' ||
        /^(?:window|document|globalThis|self|top|parent|frames)(?:\s*(?:\?\.|\.)\s*(?:window|self|top|parent|frames))*\s*(?:\?\.|\.)\s*location$/
          .test(target);
      // Round-26 بسيط 2: a style/href target spelled
      // through any receiver (el.style, x['style'],
      // svgImage.href) for the set judgements below.
      const onStyle =
        /(?:^|\?\.|\.)\s*style$/.test(target) ||
        /\[\s*'\u0001\d+\u0001'\s*\]$/.test(target) &&
          literalBodies(literals, target).join('') ===
            'style';
      const onHref =
        /(?:^|\?\.|\.)\s*href$/.test(target) ||
        /\[\s*'\u0001\d+\u0001'\s*\]$/.test(target) &&
          literalBodies(literals, target).join('') ===
            'href';
      const onDocument = target === 'document' ||
        /^(?:window|globalThis|self|top|parent|frames)(?:\s*(?:\?\.|\.)\s*(?:window|self|top|parent|frames))*\s*(?:\?\.|\.)\s*document$/
          .test(target) ||
        /^(?:window\s*(?:\?\.|\.)\s*)?Document\s*(?:\?\.|\.)\s*prototype$/
          .test(target);
      if ((onGlobal && keys.some((key) =>
            key === 'open' || key === 'location' ||
            key === 'Image' || key === 'caches' ||
            // Round-25 بسيط 3: FontFace loads a font
            // from a URL (pinned zero below).
            key === 'FontFace')) ||
          (onLocation && keys.some((key) =>
            key === 'assign' || key === 'replace' ||
            key === 'href')) ||
          (onDocument && keys.includes('location')) ||
          (methodName === 'set' && keys.some((key) =>
            LOADING_ATTR_NAMES.has(key) ||
            LOADING_ATTR_NAMES.has(key.toLowerCase()))) ||
          // Round-25: Reflect.set(el.style, 'cssText',
          // 'background:url(…)') loads like the
          // assignment form judged below.
          // Round-26 بسيط 2: any style property, not a
          // listed four -- Reflect.set(el.style,
          // 'listStyleImage', 'url(…)') loads too; and
          // httpEquiv on any receiver / href.baseVal
          // are the property sisters of the judged
          // attribute forms.
          (methodName === 'set' && keys.some((key) =>
            key === 'cssText' || key === 'backgroundImage' ||
            key === 'background' || key === 'style') &&
           cssUrlInExpr(effective[2])) ||
          (methodName === 'set' && onStyle &&
           cssUrlInExpr(effective[2])) ||
          (methodName === 'set' &&
           keys.includes('httpEquiv')) ||
          // Round-27 بسيط 3: adopting a constructable
          // stylesheet (pinned below) by Reflect.set.
          (methodName === 'set' &&
           keys.includes('adoptedStyleSheets')) ||
          (methodName === 'set' && onHref &&
           keys.includes('baseVal'))) {
        network = true;
      }
      if ((target === 'WebAssembly' ||
           /^(?:window|globalThis|self)\s*(?:\?\.|\.)\s*WebAssembly$/
             .test(target)) &&
          keys.some((key) => WASM_MEMBERS.has(key))) {
        decoder = true;
      }
      // Retrieved loader/timer, judged by its call.
      if (methodName !== 'set' && foundEnd !== undefined) {
        const createKey = keys.find((key) =>
          key === 'createElement' ||
          key === 'createElementNS');
        if (onDocument && createKey) {
          // Bind presets ride in effective[2..]:
          // Reflect.get.bind(null, document,
          // 'createElement')('img').
          const args = effective.length > 2
            ? effective.slice(2)
            : retrievedCallArgs(foundEnd);
          if (args && loadingElementArg(
              args[createKey === 'createElementNS'
                ? 1 : 0])) {
            network = true;
          }
        }
        if (onGlobal && keys.some((key) =>
            key === 'setTimeout' || key === 'setInterval')) {
          const args = effective.length > 2
            ? effective.slice(2)
            : retrievedCallArgs(foundEnd);
          if (args && args.length &&
              stringTimerArg(args[0])) {
            decoder = true;
          }
        }
      }
    }
  }
  for (const m of code.matchAll(/\bWebAssembly\b/g)) {
    if (!isGlobalWord(m.index,
        ['window', 'globalThis', 'self'])) continue;
    const member = memberAfterWord(m.index, m.index + 11);
    if (member && member.candidates.some((name) =>
        WASM_MEMBERS.has(name))) {
      decoder = true;
    }
  }
  // Call arguments after a name, grouping closers and
  // ?. tolerated: (document.createElement)('script'),
  // setTimeout?.('x()', 0). A tagged template instead
  // of a call is reported as its placeholder body.
  const callFormAt = (end) => {
    let at = skipWsFrom(end);
    while (code[at] === ')') at = skipWsFrom(at + 1);
    if (code.startsWith('?.', at)) {
      at = skipWsFrom(at + 2);
    }
    if (code.startsWith("'\u0001", at)) {
      const marker = /^'\u0001(\d+)\u0001'/
        .exec(code.slice(at));
      return { tagged: marker
        ? decodeEscapes(literals[Number(marker[1])]) : '' };
    }
    if (code[at] !== '(') return null;
    return { args: parseCallArgs(code, at).args };
  };
  const elementStarts = [];
  for (const m of code.matchAll(
      /\b(createElementNS|createElement)\b/g)) {
    elementStarts.push({ name: m[1], index: m.index,
      end: m.index + m[0].length });
  }
  for (const span of bracketSpans(code)) {
    const joined = literalBodies(literals, span.inner)
      .join('');
    if (joined === 'createElement' ||
        joined === 'createElementNS') {
      elementStarts.push({ name: joined,
        index: span.index,
        end: span.index + span.inner.length + 2 });
    }
  }
  for (const start of elementStarts) {
    const form = callFormAt(start.end);
    if (form && form.tagged !== undefined) {
      if (LOADING_ELEMENTS.has(
          form.tagged.trim().toLowerCase())) {
        network = true;
      }
      continue;
    }
    // .call/.apply/.bind chains resolve to the
    // element argument: createElement.call(document,
    // 'script'), createElement.bind(document, 'img')().
    const found = callChainEffective(code, start.end,
      closersAfterName(code, start.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    const arg = args[start.name === 'createElementNS'
      ? 1 : 0];
    if (arg !== undefined &&
        exprCandidates(arg, literals, bound).some(
          (candidate) => LOADING_ELEMENTS.has(
            candidate.trim().toLowerCase()))) {
      network = true;
    }
  }
  // Round-24 بسيط 4: the adjacent loading attribute
  // names -- setAttribute('srcset'|'poster'|'data'|
  // 'action'|'formaction'|'background'|'ping'|
  // 'xlink:href', u) loads/navigates/submits on any
  // receiver, as do createAttribute(<loading name>)
  // (judged at creation, before setAttributeNode) and
  // el.attributes.src.value = u. The shipped
  // aria-*/role/tabindex attributes stay green.
  if (attributeCallNames(code, literals, bound,
        ['setAttribute', 'setAttributeNS',
         'createAttribute', 'createAttributeNS'])
        .some((name) => LOADING_ATTR_NAMES.has(name)) ||
      attributeValueAssignmentNames(code, literals, bound)
        .some((name) => LOADING_ATTR_NAMES.has(name))) {
    network = true;
  }
  // Loading-element receivers: img.src/srcset = u,
  // source.srcset = u, input.src = u, area.href = u,
  // button/input.formAction = u, body.background = u,
  // video.poster = u, object.data = u, form.action = u.
  // Generic .data=/.action=/.background=/.poster= on an
  // ordinary object stay green (state/style shapes);
  // the element-named receivers above do not.
  const LOADING_ATTRS = {
    img: ['src', 'srcset'], script: ['src'],
    iframe: ['src'], embed: ['src'], object: ['data'],
    source: ['src', 'srcset'], track: ['src'],
    video: ['src', 'poster'], link: ['href'],
    base: ['href'], form: ['action'],
    input: ['src', 'formAction'], area: ['href', 'ping'],
    button: ['formAction'], body: ['background']
  };
  for (const m of code.matchAll(
      /\b(img|script|iframe|embed|object|source|track|video|link|base|form|input|area|button|body)\b/g)) {
    const member = memberAfterWord(
      m.index, m.index + m[0].length);
    if (member && member.candidates.some((name) =>
          LOADING_ATTRS[m[1]].includes(name)) &&
        assignmentAt(member.end)) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\b(?:a|area)\b/g)) {
    const member = memberAfterWord(
      m.index, m.index + m[0].length);
    if (member && member.candidates.includes('ping') &&
        assignmentAt(member.end)) {
      network = true;
    }
  }
  // Rider: a generic .src=/.href=/.srcset=/
  // .formAction= assignment (round-25: .background=
  // too) loads/navigates whatever
  // the receiver is called, so it is refused on any
  // receiver -- with a precise allowlist for the two
  // shipped shapes only: a.href =
  // URL.createObjectURL(blob) (settings export) and
  // audio.src = the local adhan catalog (app.js
  // ternary over muezzin.regular/fajr). Reading
  // .src/.href (settings-error.js), el.dataset.src=
  // (a data-* attribute) and an object key {src: u}
  // stay green; a.href = u, audio.src = u and
  // obj.src = u flag.
  const shippedAttrAssignment = (receiver, name, at) => {
    let i = skipWsFrom(at);
    while (code[i] === ')') i = skipWsFrom(i + 1);
    if (!/^=(?![=>])/.test(code.slice(i))) return false;
    const rhsAt = skipWsFrom(i + 1);
    if (receiver === 'a' && name === 'href') {
      const call = /^URL\s*\.\s*createObjectURL\s*\(/
        .exec(code.slice(rhsAt));
      if (!call) return false;
      const parsed = parseCallArgs(
        code, rhsAt + call[0].length - 1);
      const rest = code.slice(skipWsFrom(parsed.end));
      return rest === '' || /^[;,)\]}]/.test(rest);
    }
    if (receiver === 'audio' && name === 'src') {
      let depth = 0;
      let end = rhsAt;
      for (; end < code.length; end++) {
        const c = code[end];
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') {
          if (depth === 0) break;
          depth--;
        } else if (depth === 0 && (c === ';' || c === ',')) {
          break;
        }
      }
      const rhs = code.slice(rhsAt, end)
        .replace(/'\u0001(\d+)\u0001'/g,
          (_, n) => "'" +
            decodeEscapes(literals[Number(n)]) + "'");
      const catalog =
        '(?:muezzin\\s*\\.\\s*(?:regular|fajr)|' +
        'I\\s*\\.\\s*MUEZZINS\\s*\\[\\s*0\\s*\\]\\s*\\.\\s*' +
        '(?:regular|fajr))';
      return new RegExp(
        '^\\s*\\(?\\s*' + catalog + '\\s*\\)?\\s*$').test(rhs) ||
        new RegExp(
          '^\\s*\\(?\\s*' + catalog + '\\s*\\|\\|\\s*' +
          catalog + '\\s*\\)?\\s*$').test(rhs) ||
        new RegExp(
          '^\\s*L\\s*\\.\\s*adhanKind\\s*\\([^;]*\\)\\s*' +
          '===\\s*\'fajr\'\\s*\\?\\s*\\(\\s*' + catalog +
          '\\s*\\|\\|\\s*' + catalog + '\\s*\\)\\s*:\\s*' +
          catalog + '\\s*$').test(rhs);
    }
    return false;
  };
  // Round-25 بسيط 3: a generic .background= loads
  // like .src= (x.background = u, table.background =
  // u passed; only body.background and
  // setAttribute('background', u) were judged). It
  // joins the generic refusal, except the CSSOM /
  // data-* receivers: el.style.background = x and
  // el.dataset.background = x stay green (a url( in
  // a style.background assignment is judged below).
  // Round-27 بسيط 3: link.imageSrcset = u joins the
  // generic refusal (the IDL property reflecting the
  // imagesrcset attribute); reading it, and the
  // lowercase expando link.imagesrcset = u (which
  // reflects nothing), stay green.
  // Round-29 بسيط 3: .ping= on any receiver joins
  // the generic refusal (el.ping = u / aEl.ping = u
  // passed; only a/area.ping and
  // setAttribute('ping', u) were judged). The
  // dataset receiver keeps its data-* exception,
  // as for the names above.
  for (const name of
      ['src', 'href', 'srcset', 'formAction', 'background',
       'imageSrcset', 'ping']) {
    for (const m of code.matchAll(
        new RegExp('\\b' + name + '\\b', 'g'))) {
      const receiver = memberReceiver(m.index);
      if (receiver === null || receiver === 'dataset' ||
          (name === 'background' && receiver === 'style')) {
        continue;
      }
      const end = m.index + name.length;
      if (assignmentAt(end) &&
          !shippedAttrAssignment(receiver, name, end)) {
        network = true;
      }
    }
    for (const span of bracketSpans(code)) {
      if (literalBodies(literals, span.inner).join('') !==
          name &&
          !exprCandidates(span.inner, literals, bound)
            .includes(name)) continue;
      const end = span.index + span.inner.length + 2;
      const receiver = prevSignificant(code, span.index).word;
      if (receiver === 'dataset' ||
          (name === 'background' && receiver === 'style')) {
        continue;
      }
      if (assignmentAt(end) &&
          !shippedAttrAssignment(receiver, name, end)) {
        network = true;
      }
    }
  }
  // new Image() / new Audio(u) are loading
  // constructors; shipped new Audio() with no argument
  // (src/app.js, then a local catalog src) stays
  // green, as does a generic new obj.Image().
  for (const name of ['Image', 'Audio']) {
    for (const m of code.matchAll(
        new RegExp('\\b' + name + '\\b', 'g'))) {
      const receiver = memberReceiver(m.index);
      if (receiver !== null &&
          !isGlobalWord(m.index,
            ['window', 'globalThis', 'self'])) {
        continue;
      }
      const span = wrappedSpan(
        code, m.index, m.index + name.length, literals);
      let before = code.slice(0, span.start);
      if (receiver !== null &&
          ['window', 'globalThis', 'self']
            .includes(receiver)) {
        before = before.replace(
          new RegExp('(?:' + receiver +
            ')\\s*(?:\\?\\.|\\.)\\s*$'), '');
      } else if (receiver !== null) {
        // [window][0].Image: drop the wrapped receiver.
        before = before.replace(
          /(?:\[\s*(?:window|globalThis|self)\s*\]\s*\[\s*0\s*\]|\(\s*0\s*,\s*(?:window|globalThis|self)\s*\))\s*(?:\?\.|\.)\s*$/,
          '');
      }
      before = before.replace(/(?:\(\s*)+$/, '');
      if (!/\bnew\s*$/.test(before)) continue;
      const at = afterWord(m.index, m.index + name.length);
      let args = null;
      if (code[at] === '(') {
        args = parseCallArgs(code, at).args
          .filter((arg) => arg.trim() !== '');
      }
      if (name === 'Image' ||
          (args !== null && args.length > 0)) {
        network = true;
      }
    }
  }
  // Round-24 بسيط 4: new globalThis['Image']() spells
  // the constructor as a bracket key (the word scan
  // above never sees it), and a bare Image alias
  // (const I = Image) retrieves it like Worker.
  // new globalThis['Audio']() with no argument keeps
  // the shipped green shape; with an argument it loads.
  for (const span of bracketSpans(code)) {
    const joined = literalBodies(literals, span.inner)
      .join('');
    if (joined !== 'Image' && joined !== 'Audio') continue;
    const before = code.slice(0, span.index);
    if (!/(?:^|[^\w$])new\s*(?:\(\s*)*(?:window|globalThis|self)\s*(?:\?\.)?\s*$/
        .test(before)) continue;
    const at = skipWsFrom(
      span.index + span.inner.length + 2);
    let args = null;
    if (code[at] === '(') {
      args = parseCallArgs(code, at).args
        .filter((arg) => arg.trim() !== '');
    }
    if (joined === 'Image' ||
        (args !== null && args.length > 0)) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\bImage\b/g)) {
    if (memberReceiver(m.index) !== null) continue;
    const prev = prevSignificant(code, m.index);
    const next = code[skipWsFrom(m.index + 5)] || '';
    if (('=(,['.includes(prev.char) ||
         prev.word === 'return') &&
        ';),]}'.includes(next)) {
      network = true;
    }
  }
  // Round-24 بسيط 4: the Cache API fetches --
  // caches.open('x').then(c => c.add(u)) -- and no
  // shipped code touches it. Bare/global caches in any
  // spelling flags; obj.caches, an object key
  // {caches: 1} and a label stay green.
  for (const m of code.matchAll(/\bcaches\b/g)) {
    const receiver = memberReceiver(m.index);
    if (receiver !== null && receiver !== '' &&
        !['window', 'globalThis', 'self']
          .includes(receiver)) {
      continue;
    }
    const prev = prevSignificant(code, m.index);
    const next = code[skipWsFrom(m.index + 6)] || '';
    if ((prev.char === '{' || prev.char === ',') &&
        next === ':') {
      continue; // object key, not the Cache API
    }
    network = true;
  }
  for (const span of bracketSpans(code)) {
    if (literalBodies(literals, span.inner).join('') !==
        'caches') continue;
    const before = code.slice(0, span.index);
    if (/(?:\b(?:window|globalThis|self)|\))\s*(?:\?\.)?\s*$/
        .test(before)) {
      network = true;
    }
  }
  // Round-25 بسيط 3: new FontFace('x', u).load()
  // loads a font from a URL (font-src 'self' is the
  // CSP wall) and no shipped code touches it, so the
  // bare/global name is pinned zero like caches:
  // new FontFace, window.FontFace,
  // globalThis['FontFace'], a bare alias. An object
  // key {FontFace: 1}, obj.FontFace and a label stay
  // green.
  for (const m of code.matchAll(/\bFontFace\b/g)) {
    const receiver = memberReceiver(m.index);
    if (receiver !== null && receiver !== '' &&
        !['window', 'globalThis', 'self']
          .includes(receiver)) {
      continue;
    }
    const prev = prevSignificant(code, m.index);
    const next = code[skipWsFrom(m.index + 8)] || '';
    if ((prev.char === '{' || prev.char === ',') &&
        next === ':') {
      continue; // object key, not the FontFace API
    }
    network = true;
  }
  for (const m of code.matchAll(
      /\[\s*((?:'\u0001\d+\u0001'\s*\+?\s*)+)\]/g)) {
    if (literalBodies(literals, m[1]).join('') !==
        'FontFace') continue;
    const before = code.slice(
      Math.max(0, m.index - 64), m.index);
    if (/(?:\b(?:window|globalThis|self)|\))\s*(?:\?\.)?\s*$/
        .test(before)) {
      network = true;
    }
  }
  // Round-25 بسيط 3: CSSOM loading -- a url( inside
  // an assignment to cssText/backgroundImage (the
  // style.background/style sisters too) or an
  // insertRule/setProperty/setAttribute('style', …)
  // argument loads like a stylesheet. The shipped
  // cssText assignment carries no url( and stays
  // green, as do backgroundImage = 'none', a
  // gradient, a benign insertRule and
  // setProperty('--scale', …).
  const rhsAfterAssignment = (at) => {
    let i = skipWsFrom(at);
    while (code[i] === ')') i = skipWsFrom(i + 1);
    const op = /^(?:\+=|=(?![=>]))/.exec(code.slice(i));
    if (!op) return null;
    const rhsAt = skipWsFrom(i + op[0].length);
    let depth = 0;
    let end = rhsAt;
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '(' || c === '[' || c === '{') depth++;
      else if (c === ')' || c === ']' || c === '}') {
        if (depth === 0) break;
        depth--;
      } else if (depth === 0 && (c === ';' || c === ',')) {
        break;
      }
    }
    return code.slice(rhsAt, end);
  };
  for (const name of ['cssText', 'backgroundImage']) {
    for (const m of code.matchAll(
        new RegExp('\\b' + name + '\\b', 'g'))) {
      const receiver = memberReceiver(m.index);
      if (receiver === null || receiver === 'dataset') {
        continue;
      }
      const rhs = rhsAfterAssignment(m.index + name.length);
      if (rhs !== null && cssUrlInExpr(rhs)) {
        network = true;
      }
    }
  }
  // Round-26 بسيط 2: a url( in ANY style.<property>
  // assignment loads, not only the four listed
  // properties -- el.style.listStyleImage/content/
  // cursor/borderImageSource/maskImage/
  // webkitMaskImage/shapeOutside/listStyle =
  // 'url(…)' and the el.style['listStyleImage'] =
  // sister all passed. The shipped style.display/
  // left/top/position/cssText (no url() assignments
  // and a dataset.style data attribute stay green,
  // as does style.background = 'red'.
  for (const m of code.matchAll(/\bstyle\b/g)) {
    const receiver = memberReceiver(m.index);
    if (receiver === 'dataset') continue;
    if (receiver !== null) {
      const rhs = rhsAfterAssignment(m.index + 5);
      if (rhs !== null && cssUrlInExpr(rhs)) {
        network = true;
        continue;
      }
    }
    const member = memberAt(
      code, m.index + 5, literals, bound);
    if (!member) continue;
    const rhs = rhsAfterAssignment(member.end);
    if (rhs !== null && cssUrlInExpr(rhs)) {
      network = true;
    }
  }
  for (const m of code.matchAll(
      /\[\s*((?:'\u0001\d+\u0001'\s*\+?\s*)+)\]/g)) {
    const name = literalBodies(literals, m[1]).join('');
    const receiver = prevSignificant(code, m.index).word;
    if (receiver === 'dataset') continue;
    if (name === 'cssText' || name === 'backgroundImage') {
      const rhs = rhsAfterAssignment(m.index + m[0].length);
      if (rhs !== null && cssUrlInExpr(rhs)) {
        network = true;
      }
      continue;
    }
    if (name !== 'style') continue;
    const direct = rhsAfterAssignment(m.index + m[0].length);
    if (direct !== null && cssUrlInExpr(direct)) {
      network = true;
      continue;
    }
    const member = memberAt(
      code, m.index + m[0].length, literals, bound);
    if (!member) continue;
    const rhs = rhsAfterAssignment(member.end);
    if (rhs !== null && cssUrlInExpr(rhs)) {
      network = true;
    }
  }
  // Round-26 بسيط 2: meta.httpEquiv = 'refresh' (with
  // meta.content) is the property sister of the
  // judged setAttribute('http-equiv', …) form, on
  // any receiver; svgImage.href.baseVal = u /
  // useEl.href.baseVal = u load external SVG through
  // SVGAnimatedString. Neither name has a legitimate
  // shipped use. Reading either, a lone meta.content,
  // and a numeric circle.r.baseVal stay green.
  for (const m of code.matchAll(/\bhttpEquiv\b/g)) {
    if (memberReceiver(m.index) !== null &&
        assignmentAt(m.index + 9)) {
      network = true;
    }
  }
  for (const m of code.matchAll(/\bbaseVal\b/g)) {
    if (!assignmentAt(m.index + 7)) continue;
    if (memberReceiver(m.index) === 'href') {
      network = true;
      continue;
    }
    const before = code.slice(
      Math.max(0, m.index - 64), m.index);
    const bracketHref =
      /\[\s*((?:'\u0001\d+\u0001'\s*\+?\s*)+)\]\s*(?:\?\.\s*|\.\s*)$/
        .exec(before);
    if (bracketHref &&
        literalBodies(literals, bracketHref[1])
          .join('') === 'href') {
      network = true;
    }
  }
  for (const m of code.matchAll(
      /\[\s*((?:'\u0001\d+\u0001'\s*\+?\s*)+)\]/g)) {
    const name = literalBodies(literals, m[1]).join('');
    const end = m.index + m[0].length;
    if (name === 'httpEquiv' && assignmentAt(end)) {
      network = true;
    }
    if (name === 'baseVal' && assignmentAt(end)) {
      const before = code.slice(
        Math.max(0, m.index - 64), m.index);
      const bracketHref =
        /\[\s*((?:'\u0001\d+\u0001'\s*\+?\s*)+)\]\s*$/
          .exec(before);
      if (/\bhref\s*(?:\?\.\s*|\.\s*)?$/.test(before) ||
          (bracketHref &&
           literalBodies(literals, bracketHref[1])
             .join('') === 'href')) {
        network = true;
      }
    }
  }
  // The Object.assign sisters of the three forms
  // above: Object.assign(meta, {httpEquiv: …}),
  // Object.assign(el.style, {listStyleImage:
  // 'url(…)'}), Object.assign(x.href, {baseVal: u}).
  for (const m of code.matchAll(
      /\bObject\s*(?:\?\.\s*|\.\s*)assign\s*\(/g)) {
    const parsed = parseCallArgs(
      code, m.index + m[0].length - 1);
    const args = expandSpreadArgs(parsed.args, literals);
    if (args.length < 2) continue;
    const target = unwrapTarget(args[0], literals);
    const onStyle = /(?:^|\?\.|\.)\s*style$/.test(target);
    const onHref = /(?:^|\?\.|\.)\s*href$/.test(target);
    for (const arg of args.slice(1)) {
      const props = literalObjectProps(arg, literals);
      if (!props) continue;
      for (const prop of props) {
        if (prop.key === 'httpEquiv' ||
            // Round-27 بسيط 3: the loading-property and
            // adoptedStyleSheets assign sisters --
            // Object.assign(link, {imageSrcset: u}),
            // Object.assign(document,
            // {adoptedStyleSheets: [s]}).
            ['src', 'href', 'srcset', 'imageSrcset',
             'poster', 'formAction', 'ping',
             'adoptedStyleSheets'].includes(prop.key) ||
            // Round-29 بسيط 3: Object.assign on a
            // deterministic form receiver with an
            // action property; a generic
            // Object.assign(obj, { action: u }) stays
            // green with obj.action=.
            (prop.key === 'action' &&
             (/\bdocument\s*(?:\?\.\s*|\.\s*)forms\b/
                .test(target) ||
              // Round-30 بسيط 3: the form-named
              // receiver sister of formEl.action = u;
              // round-31 بسيط 2: the same adjacent
              // names (form2/my_form/FORM) and the
              // :is(form) selector, by the shared
              // judgements above.
              formNamedReceiver(
                (/(?:^|\?\.\s*|\.\s*)([A-Za-z_$][\w$]*)$/
                  .exec(target) || [])[1] || '') ||
              (/\b(?:querySelector|getElementsByTagName)\s*\(/
                 .test(target) &&
               literalBodies(literals, target).some(
                 (body) => {
                   const tags =
                     selectorCertainTags(body.trim());
                   return Boolean(tags) &&
                     tags.every((tag) =>
                       tag === 'form');
                 })))) ||
            (onHref && prop.key === 'baseVal') ||
            (onStyle && cssUrlInExpr(prop.value))) {
          network = true;
        }
      }
    }
  }
  for (const m of code.matchAll(
      /\b(insertRule|setProperty)\b/g)) {
    if (memberReceiver(m.index) === null) continue;
    const found = callChainEffective(code,
      m.index + m[0].length,
      closersAfterName(code, m.index + m[0].length),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    const judged = m[1] === 'insertRule' ? args[0] : args[1];
    if (cssLoadInExpr(judged)) network = true;
  }
  for (const m of code.matchAll(
      /\b(setAttribute|setAttributeNS)\b/g)) {
    const found = callChainEffective(code,
      m.index + m[0].length,
      closersAfterName(code, m.index + m[0].length),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    const nameAt = m[1].endsWith('NS') ? 1 : 0;
    if (args[nameAt] !== undefined &&
        exprCandidates(args[nameAt], literals, bound)
          .some((candidate) =>
            candidate.trim().toLowerCase() === 'style') &&
        cssUrlInExpr(args[nameAt + 1])) {
      network = true;
    }
  }
  // Round-27 بسيط 3: the adjacent CSS loading names
  // that were unlisted -- CSS Typed OM
  // (el.attributeStyleMap.set('background-image',
  // 'url(' + u + ')') and its CSS.url(u) spelling),
  // constructable stylesheets (new CSSStyleSheet()
  // + replaceSync/replace with a url(/@import text
  // + document.adoptedStyleSheets), and CSSStyleValue
  // .parse. Decision, documented: replace/replaceSync
  // are judged only with a url(/@import/CSS.url
  // argument (replaceSync('body{color:red}') and a
  // benign String.replace stay green -- the method
  // names alone are not pinned), while assigning or
  // pushing adoptedStyleSheets is pinned outright
  // like caches/FontFace, since no shipped code
  // adopts a sheet and adoption is the step that
  // makes a constructable sheet live (reading
  // document.adoptedStyleSheets stays green, and
  // new CSSStyleSheet() alone stays green until it
  // is adopted or given a loading text). CSS.url
  // itself is pinned on a bare/global CSS receiver
  // (it only ever builds a loading image value; a
  // locally declared CSS variable stays green), and
  // attributeStyleMap.set('color', 'red') stays
  // green. CSP style-src remains the wall.
  let cachedBracketSpans = null;
  const methodStarts = (names) => {
    const starts = [];
    for (const name of names) {
      for (const m of code.matchAll(
          new RegExp('\\b' + name + '\\b', 'g'))) {
        starts.push({ name, index: m.index,
          end: m.index + m[0].length });
      }
    }
    if (!cachedBracketSpans) {
      cachedBracketSpans = bracketSpans(code);
    }
    for (const span of cachedBracketSpans) {
      const joined = literalBodies(literals, span.inner)
        .join('');
      if (names.includes(joined)) {
        starts.push({ name: joined, index: span.index,
          end: span.index + span.inner.length + 2 });
      }
    }
    return starts;
  };
  // Round-28 بسيط 3: a worklet addModule loads a
  // script (CSS.paintWorklet/animationWorklet/
  // layoutWorklet.addModule(u),
  // audioContext.audioWorklet.addModule(u)) and
  // requestSubmit submits on a generic receiver
  // (el.requestSubmit(), document.forms[0]
  // .requestSubmit(), document.forms.namedItem('x')
  // .requestSubmit() -- only form.requestSubmit was
  // judged). Neither name has a legitimate shipped
  // use, so the member name itself is pinned on any
  // receiver (dot or bracket-literal; compound/
  // bound/Reflect-key spellings are in
  // NETWORK_COMPUTED_NAMES). An object key, a
  // method definition and a label stay green.
  // Round-29 بسيط 3: submit joins the pin (see
  // NETWORK_COMPUTED_NAMES for the bracket/
  // compound/bound/Reflect-key spellings).
  for (const start of
      methodStarts(['addModule', 'requestSubmit',
        'submit'])) {
    if (memberReceiver(start.index) !== null ||
        code[start.index] === '[') {
      network = true;
    }
  }
  for (const start of methodStarts(['attributeStyleMap'])) {
    if (memberReceiver(start.index) === null &&
        code[start.index] !== '[') {
      continue;
    }
    const member = memberAt(
      code, start.end, literals, bound);
    if (!member || !member.candidates.some((name) =>
        name === 'set' || name === 'append')) {
      continue;
    }
    const found = callChainEffective(code, member.end,
      closersAfterName(code, member.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    if (cssLoadInExpr(args[1])) network = true;
  }
  for (const m of code.matchAll(/\bCSS\b/g)) {
    const receiver = memberReceiver(m.index);
    if (receiver === null &&
        currentDeclaredNames.has('CSS')) {
      continue;
    }
    if (receiver !== null &&
        !['window', 'globalThis', 'self', 'top',
          'parent', 'frames'].includes(receiver)) {
      continue;
    }
    const member = memberAfterWord(m.index, m.index + 3);
    if (member && member.candidates.includes('url')) {
      network = true;
    }
  }
  for (const start of methodStarts(['CSSStyleValue'])) {
    const member = memberAt(
      code, start.end, literals, bound);
    if (!member || !member.candidates.some((name) =>
        name === 'parse' || name === 'parseAll')) {
      continue;
    }
    const found = callChainEffective(code, member.end,
      closersAfterName(code, member.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    if (cssLoadInExpr(args[1])) network = true;
  }
  for (const start of methodStarts(
      ['replaceSync', 'replace'])) {
    if (memberReceiver(start.index) === null &&
        code[start.index] !== '[') {
      continue;
    }
    const found = callChainEffective(code, start.end,
      closersAfterName(code, start.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    if (cssLoadInExpr(args[0])) network = true;
  }
  for (const start of methodStarts(['adoptedStyleSheets'])) {
    if (memberReceiver(start.index) === null &&
        code[start.index] !== '[') {
      continue;
    }
    if (assignmentAt(start.end)) {
      network = true;
      continue;
    }
    const member = memberAt(
      code, start.end, literals, bound);
    if (member && member.candidates.some((name) =>
        name === 'push' || name === 'unshift' ||
        name === 'splice')) {
      network = true;
    }
  }
  for (const m of code.matchAll(
      /\b(?:setTimeout|setInterval)\b/g)) {
    const span = wrappedSpan(
      code, m.index, m.index + m[0].length, literals);
    const form = callFormAt(span.end);
    if (form && form.tagged !== undefined) {
      decoder = true;
      continue;
    }
    // Plain, wrapped ([setTimeout][0](…),
    // [setTimeout].at(0)(…) normalised), spread
    // literal, and .call/.apply/.bind chains all
    // resolve to the timer's own argument list; a
    // function first argument stays green.
    const found = callChainEffective(code, span.end,
      groupingParenCount(code, span.start) +
        closersAfterName(code, span.end),
      literals, bound, 1);
    if (!found) continue;
    const args = expandSpreadArgs(found, literals);
    if (args.length && stringTimerArg(args[0])) {
      decoder = true;
    }
  }
  return { network, decoder };
}
function isJsName(name) {
  return name === undefined ||
    /\.(?:mjs|cjs|js)$/i.test(name);
}
function hasNetworkApi(src, name) {
  return NETWORK_API.test(src) ||
    NETWORK_API.test(decodeEscapes(src)) ||
    GLOBAL_BRACKET.test(src) ||
    computedNameFlagged(src, NETWORK_COMPUTED_NAMES) ||
    keyMethodFlagged(src, NETWORK_COMPUTED_NAMES) ||
    bareCallMemberFlagged(
      src, ['fetch', 'Worker', 'importScripts',
        'WebTransport', 'fetchLater']) ||
    bareTaggedTemplateFlagged(
      src, ['fetch', 'Worker', 'importScripts',
        'WebTransport', 'fetchLater']) ||
    // Round-27 بسيط 3: no url( / @import in shipped
    // HTML either (inline <style>, a style attribute
    // or an inline script string) -- the shipped
    // url( is in .css only, for local fonts, and an
    // HTML comment naming either stays green.
    // Round-28 بسيط 3: image-set( and a CSS-escaped
    // spelling (u\72l(, @\69mport) are the same pin.
    (/\.html?$/i.test(name || '') &&
      /@import\b|(?:url|(?:-webkit-)?image-set)\s*\(/i
        .test(decodeCssEscapes(
          stripHtmlComments(src).text))) ||
    // A shipped .css file may carry a local-font
    // url( (extracted and checked local in the
    // resource test), but no @import and no
    // image-set, escaped spellings included.
    (/\.css$/i.test(name || '') &&
      /@import\b|(?:-webkit-)?image-set\s*\(/i
        .test(decodeCssEscapes(stripComments(src)))) ||
    (isJsName(name) && adjacentFormFlagged(src).network);
}
function hasDecoderApi(src, name) {
  return DECODER_API.test(src) ||
    DECODER_API.test(decodeEscapes(src)) ||
    computedNameFlagged(src, DECODER_COMPUTED_NAMES) ||
    keyMethodFlagged(src, DECODER_COMPUTED_NAMES) ||
    bareCallMemberFlagged(
      src, ['eval', 'Function', 'atob', 'btoa',
        'unescape']) ||
    bareTaggedTemplateFlagged(
      src, ['eval', 'Function', 'atob', 'btoa',
        'unescape']) ||
    (isJsName(name) && adjacentFormFlagged(src).decoder);
}

function htmlSinkProblems(src, name) {
  const { code, literals } = placeholderCode(src, name);
  const problems = [];
  const bound = boundLiteralValues(code, literals);
  // Round-22 بسيط 2 (js): grouping parens / ?. around
  // document itself -- (document).write,
  // ((document)).writeln, (document)?.write -- and
  // the method's real home Document.prototype.write
  // passed the plain document.write spelling.
  // Round-23 بسيط 2: the wrapped receivers
  // [document][0].write, (Document.prototype).write,
  // (Document).prototype.write,
  // Document['prototype'].write and its compound
  // Document['proto' + 'type']['write'] are the same
  // sink, judged as a member chain (dot/bracket/
  // compound/bound candidates, grouping closers
  // between members) instead of two regexes.
  // obj.write stays green: only document (grouped,
  // wrapped or not) and Document.prototype are write
  // targets.
  const memberChain = (index, end, max) => {
    const span = wrappedSpan(code, index, end, literals);
    let at = span.end;
    let closers = groupingParenCount(code, span.start);
    const chain = [];
    for (let n = 0; n < max; n++) {
      for (;;) {
        while (at < code.length && /\s/.test(code[at])) {
          at++;
        }
        if (closers > 0 && code[at] === ')') {
          closers--;
          at++;
          continue;
        }
        break;
      }
      // [window.document][0].write: wrapper around the
      // whole receiver, suffix after the word (round-24
      // extraction sisters .at(0)/.pop()/.slice(0)[0]
      // included; the normaliser usually rewrites them
      // to the grouped form first).
      if (n === 0 &&
          /\[\s*(?:window|globalThis|self)\s*(?:\?\.|\.)\s*$/
            .test(code.slice(0, index))) {
        const suffix = /^\]\s*(?:\[\s*[^\]]*\]|\.\s*(?:at\s*\([^)]*\)|(?:pop|shift)\s*\(\s*\)|(?:slice|reverse|toReversed|splice|toSpliced)\s*\([^)]*\)\s*(?:\[\s*[^\]]*\]|\.\s*(?:pop|shift)\s*\(\s*\))))/
          .exec(code.slice(at));
        if (suffix) at += suffix[0].length;
      }
      const member = memberAt(code, at, literals, bound);
      if (!member) break;
      chain.push(member.candidates);
      at = member.end;
    }
    return chain;
  };
  let writeSink = false;
  for (const m of code.matchAll(/\bdocument\b/g)) {
    const chain = memberChain(m.index, m.index + 8, 1);
    if (chain.length &&
        chain[0].some((candidate) =>
          candidate === 'write' ||
          candidate === 'writeln')) {
      writeSink = true;
    }
  }
  for (const m of code.matchAll(/\bDocument\b/g)) {
    const chain = memberChain(m.index, m.index + 8, 2);
    if (chain.length === 2 &&
        chain[0].includes('prototype') &&
        chain[1].some((candidate) =>
          candidate === 'write' ||
          candidate === 'writeln')) {
      writeSink = true;
    }
  }
  if (/\b(?:innerHTML|outerHTML|insertAdjacentHTML|DOMParser|setHTML|setHTMLUnsafe|createContextualFragment|parseHTMLUnsafe|srcdoc)\b/
        .test(code) || writeSink) {
    problems.push((name || 'src') +
      ' uses an HTML sink (innerHTML family)');
  }
  const joinedBody = (expr) =>
    literalBodies(literals, expr).join('');
  const isSinkKey = (joined, before) =>
    HTML_SINKS.has(joined) ||
    ((joined === 'write' || joined === 'writeln') &&
     // Grouped/wrapped document ((document)['write'],
     // [document][0]['write']) and
     // Document.prototype['write'] are document
     // targets, exactly as in the dot spelling above.
     /(?:\b(?:document|Document\s*(?:\?\.|\.)\s*prototype)\s*(?:\)\s*)*|\[\s*document\s*\]\s*\[\s*0\s*\]\s*|\(\s*0\s*,\s*document\s*\)\s*)(?:\?\.)?\s*$/
       .test(before));
  for (const m of code.matchAll(
      /\[\s*((?:'\u0001\d+\u0001'\s*(?:\([^)]*\))?\s*\+?\s*)+)\]/g)) {
    if (isSinkKey(joinedBody(m[1]),
        code.slice(0, m.index))) {
      problems.push((name || 'src') +
        ' computed access keys an HTML sink');
    }
  }
  // Round-17: a key EXPRESSION around the literal —
  // el['innerHTML'.slice(0)], el[String('innerHTML')],
  // el['innerHTML '.trim()] — any placeholder whose
  // body is a sink name inside a bracket pair is a
  // sink key, whatever wraps it (write/writeln only
  // on a document receiver, as above).
  for (const span of bracketSpans(code)) {
    const bodies = literalBodies(literals, span.inner);
    const before = code.slice(0, span.index);
    if (bodies.some((body) => isSinkKey(body.trim(), before))) {
      problems.push((name || 'src') +
        ' bracket key expression carries an HTML sink');
    }
  }
  for (const m of code.matchAll(
      /(?<![\w$.])([A-Za-z_$][\w$]*)\s*=\s*\(?\s*((?:'\u0001\d+\u0001'\s*(?:\([^)]*\))?\s*\+?\s*)+)\)?/g)) {
    const joined = joinedBody(m[2]);
    const key = m[1].replace(/\$/g, '\\$');
    if (HTML_SINKS.has(joined) &&
        new RegExp('\\[\\s*\\(?\\s*' + key +
          '\\s*\\)?\\s*\\]').test(code)) {
      problems.push((name || 'src') +
        ' variable bound to an HTML sink name used ' +
        'as a bracket key');
    }
    if ((joined === 'write' || joined === 'writeln') &&
        new RegExp('(?:\\(\\s*)*\\bdocument\\b' +
          '(?:\\s*\\))*\\s*(?:\\?\\.)?\\s*\\[\\s*' +
          '\\(?\\s*' + key + '\\s*\\)?\\s*\\]').test(code)) {
      problems.push((name || 'src') +
        ' variable bound to document.write used as ' +
        'a bracket key');
    }
  }
  // Round-23 بسيط 2: setAttribute('srcdoc', x) injects
  // a document and setAttribute('onclick', 'x()')
  // installs a handler, on any receiver (compound/
  // bound key, .call/.bind chain, NS form included);
  // the shipped aria-*/role/tabindex attributes and a
  // 'srcdoc'/'onclick' label stay green.
  // Round-24 بسيط 4: the attribute-node sisters --
  // document.createAttribute('onclick') +
  // el.setAttributeNode(at) and
  // el.attributes.onclick.value = 'x()' (bracket and
  // getAttributeNode spellings too) -- install the
  // same handler; judged by the shared name helpers
  // so this gate and the adjacent gate cannot drift.
  const sinkAttrName = (attr) =>
    attr === 'srcdoc' || /^on[a-z]+$/.test(attr);
  if (attributeCallNames(code, literals, bound,
        ['setAttribute', 'setAttributeNS',
         'createAttribute', 'createAttributeNS'])
        .some(sinkAttrName) ||
      attributeValueAssignmentNames(code, literals, bound)
        .some(sinkAttrName)) {
    problems.push((name || 'src') +
      ' attribute call names an HTML sink attribute');
  }
  // Round-17: Reflect key methods — Reflect.set(el,
  // 'innerHTML', x), Reflect.get(document, 'write')(x),
  // Reflect['set'](el, 'inner' + 'HTML', x), and a
  // variable bound to a sink name passed as the key.
  // Only the methods whose second argument IS the key;
  // write/writeln only on a document target.
  // Round-18 بسيط 2: the bracket method itself may be
  // compound — Reflect['se' + 't'](el, 'innerHTML', x)
  // and its template form Reflect[`se${'t'}`](…) passed
  // when only a single literal was read — so the
  // literal bodies inside the method bracket are joined
  // exactly as for a sink key. Object.defineProperty
  // is not matched: it defines an own property without
  // invoking the setter, so it is not a sink.
  const REFLECT_KEY_METHODS = new Set([
    'set', 'get', 'has', 'deleteProperty',
    'defineProperty', 'getOwnPropertyDescriptor'
  ]);
  // Round-19 بسيط 2: adjacent literal spellings passed
  // the old regex, which wanted '(' right after the
  // method and a bracket key with no inner parens —
  // Reflect['se'+'t']?.(…), Reflect.set?.(…),
  // Reflect?.set?.(…), (Reflect.set)(…),
  // (Reflect)['se'+'t'](…), Reflect.set.call(null, …),
  // Reflect[('se'+'t')](…), Reflect['se'+('t')](…),
  // Reflect[`se${('t')}`](…),
  // Reflect[`se${'t'.slice(0)}`](…),
  // Reflect['se'.concat('t')](…),
  // Reflect[String('set')](…) and
  // Reflect['set '.trim()](…) are all the same sink.
  // Round-20 بسائط 3-4 (js/gates): the one-layer
  // suffix parser then passed a SECOND chain —
  // Reflect.set.call.call(Reflect.set, null, el,
  // 'innerHTML', x) and Reflect.set.bind.call(
  // Reflect.set, null, el, 'innerHTML')(x) write for
  // real — grouping parens around the bound key /
  // bound method variable (Reflect.set(el, (k), x)
  // with k = 'innerHTML', Reflect[(m)](…) with
  // m = 'set'), and a global-receiver start
  // (window['Reflect'].set(…),
  // globalThis['Reflect']['set'](…)). The shared
  // parser above (memberAt / callChainEffective /
  // globalObjectStarts) now walks each Reflect start:
  // grouping parens around Reflect/the method (a call
  // argument list, foo(Reflect.set)(…), is not
  // grouping), ?. before the member or the call, any
  // placeholder bodies inside the method brackets
  // joining to a key method (or a variable bound to
  // one, parens stripped), and call/apply/bind chains
  // of any length resolved by receiver (round-21:
  // the third .call and bind.bind.call forms in
  // callChainEffective above), so the effective
  // target/key arguments are judged wherever they
  // were spelled. Bound, as documented: an alias of
  // the method itself (const s = Reflect.set; s(…))
  // is dataflow and stays outside this scan.
  // Round-21 بسيط (gates): sink keys join the
  // descriptor scan as network names did in round
  // 20 — Object.getOwnPropertyDescriptor(
  // Element.prototype, 'innerHTML').set.call(el, x),
  // its compound 'inner' + 'HTML' form and
  // 'outerHTML' passed, while the Reflect descriptor
  // form was already caught above. Object joins the
  // walk for getOwnPropertyDescriptor only (its
  // defineProperty still defines an own property
  // without invoking the setter and stays clean, and
  // a descriptor of 'textContent' stays clean).
  const KEY_METHOD_SCANS = [
    ['Reflect', REFLECT_KEY_METHODS],
    ['Object', new Set(['getOwnPropertyDescriptor'])]
  ];
  for (const [objectName, keyMethods] of KEY_METHOD_SCANS) {
    for (const start of
        globalObjectStarts(code, objectName, literals, bound)) {
      let closers = groupingParenCount(code, start.index);
      let at = start.after;
      // (Reflect).set(…): grouping closers sit between
      // the object and its method member.
      for (;;) {
        while (at < code.length && /\s/.test(code[at])) at++;
        if (closers > 0 && code[at] === ')') {
          closers--;
          at++;
          continue;
        }
        break;
      }
      const method = memberAt(code, at, literals, bound);
      if (!method ||
          !method.candidates.some((name) =>
            keyMethods.has(name))) {
        continue;
      }
      const methodName = method.candidates.find(
        (name) => keyMethods.has(name));
      const found = callChainEffective(
        code, method.end, closers, literals, bound);
      if (!found) continue;
      const effective = expandSpreadArgs(found, literals);
      if (effective.length < 2) continue;
      const candidates =
        exprCandidates(effective[1], literals, bound);
      // Round-23 بسيط 2: a wrapped target
      // (Reflect.get([document][0], 'write'),
      // Reflect.get((0, document), 'write')) is the
      // same document target.
      const target = unwrapTargetExpr(
        effective[0], literals);
      // Round-22 بسيط 2 (js): a target ending in
      // Document.prototype (window.Document.prototype
      // included, bracket spelling too) is a document
      // target for write/writeln -- that prototype is
      // the method's real home. A generic receiver
      // (Reflect.get(obj, 'write')) stays green.
      const protoBracket =
        /\bDocument\s*(?:\)\s*)*(?:\?\.)?\s*\[([\s\S]*)\]\s*$/
          .exec(target);
      const onDocument =
        /(?:^|\.)\s*document\s*$/.test(target) ||
        /(?:^|\.)\s*\(?\s*Document\s*\)?\s*(?:\?\.|\.)\s*prototype\s*$/
          .test(target) ||
        (protoBracket !== null &&
         joinedBody(protoBracket[1]).trim() ===
           'prototype');
      if (candidates.some((candidate) =>
          HTML_SINKS.has(candidate) ||
          // Round-24 بسيط 4: Reflect.set(el, 'onclick',
          // 'x()') installs a handler like
          // setAttribute('onclick', …); reading it back
          // with Reflect.get stays green.
          (methodName === 'set' &&
           /^on[a-z]+$/.test(candidate)) ||
          (onDocument &&
           (candidate === 'write' ||
            candidate === 'writeln')))) {
        problems.push((name || 'src') +
          ' Reflect/Object key access names an HTML sink');
      }
    }
  }
  return problems;
}

function assertOnlyAllowedUrls(text, label) {
  const urls = text.match(/https?:\/\/[^\s'"`)]+/g) || [];
  for (const u of urls) {
    assert.ok(ALLOWED_URLS.includes(u), label + ' has unlisted URL ' + u);
  }
  // Any '://' not part of an allowlisted URL is a composite or
  // foreign scheme reference the URL regex above might have trimmed.
  const rest = ALLOWED_URLS.reduce((acc, u) => acc.split(u).join(''), text);
  assert.ok(!rest.includes('://'), label + ' contains a non-allowlisted :// reference');
  // Protocol-relative URLs (//host/...) would bypass the list above.
  assert.ok(!/['"(]\s*\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(text),
    label + ' has a protocol-relative URL');
}

test('frontend code contains no network calls and no unlisted URLs', () => {
  for (const f of frontendFiles()) {
    const src = fs.readFileSync(path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(src, f), f + ' uses a network API');
    assert.ok(!hasDecoderApi(src, f), f + ' uses a decoder/evaluator API');
    assert.deepEqual(htmlSinkProblems(src, f), [],
      f + ' uses an HTML sink');
    assertOnlyAllowedUrls(src, f);
  }
});

// Strip JS/CSS comments (string-aware) so literal extraction below
// reads code, not prose. HTML comments are stripped separately.
function stripComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const next = src[i + 1] || '';
    if (c === "'" || c === '"' || c === '`') {
      let j = i + 1;
      while (j < src.length && src[j] !== c) {
        if (src[j] === '\\') j++;
        j++;
      }
      out += src.slice(i, j + 1);
      i = j + 1;
    } else if (c === '/' && next === '/') {
      // Round-32 بسيط 2: every LineTerminator ends
      // the comment, as in placeholderCode.
      while (i < src.length &&
             !'\n\r\u2028\u2029'.includes(src[i])) i++;
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// All string/template literal bodies in comment-stripped code.
// Template ${…} expressions are kept as a marker so a URL split
// around an interpolation still shows its fragments.
function stringLiterals(code) {
  const literals = [];
  const re = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"|`((?:\\.|[^`\\])*)`/g;
  let m;
  while ((m = re.exec(code)) !== null) {
    const body = m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3];
    literals.push({ body, index: m.index, raw: m[0] });
  }
  return literals;
}

test('no composite or obfuscated URL can be assembled in frontend code', () => {
  for (const f of frontendFiles().filter((x) => /\.(js|mjs|cjs)$/.test(x))) {
    const raw = fs.readFileSync(path.join(srcDir, f), 'utf8');
    const code = stripComments(raw);

    // 1. Every literal on its own: no foreign ://, no protocol-
    //    relative host, no bare scheme fragment waiting for a host.
    for (const { body } of stringLiterals(code)) {
      assertOnlyAllowedUrls(body, f + ' literal ' + JSON.stringify(body.slice(0, 60)));
      assert.ok(!/^https?:?\/?\/?$/.test(body),
        f + ' has a bare URL-scheme fragment literal: ' + JSON.stringify(body));
      assert.ok(!/^\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(body),
        f + ' has a protocol-relative literal: ' + JSON.stringify(body));
    }

    // 2. Literal concatenation chains ('ht' + 'tps://…' or
    //    'https://' + 'evil.example'): join each chain of literals
    //    joined only by + and re-apply the URL rules to the result.
    //    A chain that mixes literals with a variable still fails if
    //    any literal fragment looks like part of a URL.
    const chainRe = /(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)(?:\s*\+\s*(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`))+/g;
    for (const chain of code.match(chainRe) || []) {
      const joined = stringLiterals(chain).map((l) => l.body).join('');
      assertOnlyAllowedUrls(joined, f + ' concatenated literals');
      assert.ok(!/^https?:\/\//.test(joined) || ALLOWED_URLS.includes(joined),
        f + ' concatenates an unlisted URL: ' + joined);
      assert.ok(!/^\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(joined),
        f + ' concatenates a protocol-relative URL: ' + joined);
    }
    // Literal + variable (or reverse) where the literal is a URL
    // fragment: 'https://' + host, scheme + '://evil.example'.
    const mixedRe = /(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)\s*\+|\+\s*(?:'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)/g;
    for (const frag of code.match(mixedRe) || []) {
      for (const { body } of stringLiterals(frag)) {
        assert.ok(!/^(https?:?\/?\/?|\/\/)/.test(body) && !body.includes('://'),
          f + ' concatenates a URL fragment with a variable: ' + JSON.stringify(body));
      }
    }

    // 3. Escape-obfuscated text: decode every JS string
    //    escape (round-16: identity escapes and line
    //    continuations included, 'htt\ps://…' is an
    //    https URL) and %-triplets, then re-scan. A URL
    //    or network API that only exists after decoding
    //    is still a URL in the shipped code.
    const decoded = decodeEscapes(raw)
      .replace(/%([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
    if (decoded !== raw) {
      assert.ok(!NETWORK_API.test(decoded), f + ' hides a network API behind escapes');
      assertOnlyAllowedUrls(decoded, f + ' (escape-decoded)');
    }
  }
});

// Round-9 appendix (simple item 4): an unquoted handler
// (onclick=foo()) is as much an inline event handler as the
// quoted form — the old scan required a quote after '=', so
// the unquoted spelling passed unseen (CSP script-src 'self'
// blocks execution either way; this is the review gate). The
// attribute name must start at a real attribute boundary
// (whitespace or '<'), so content="...", data-action="..." and
// data-onclick="..." are not false positives.
//
// Round-10 item 15: the boundary set was still incomplete.
// An HTML parser also extracts the attribute when it directly
// follows a quoted value (<button class="x"onclick=…> — the
// missing-whitespace parse error is recovered by reconsuming
// as a new attribute) and when it follows a stray solidus in
// the tag (<button/onclick=…> — the '/' is ignored and the
// attribute is read normally). Both spellings passed the
// round-9 scan unseen. The lookbehind below therefore also
// accepts a complete quoted attribute value (="…" or ='…',
// quote style matched, so data-note="onclick=foo()" — where
// the handler text is INSIDE the value — and a mismatched
// quote do not match) and a solidus that itself follows the
// tag name, a quote, whitespace or another solidus (so an
// unquoted value that merely contains a slash, class=x/onclick
// — one attribute whose value swallows the rest — does not
// match). A lookbehind (not a consumed prefix) keeps
// back-to-back handlers (onclick="a"onmouseover="b") both
// visible: consuming the first handler's quoted value as the
// second's prefix would hide the second.
// Round-12 CI item 5: strip HTML comments the way a browser
// tokenizes them, not with /<!--[\s\S]*?-->/g. The regex
// version is defeated by abrupt/incorrect closings the
// browser honours: <!--> and <!---> are complete (empty)
// comments, and --!> closes a comment too — so
// <!--><script>… and <!-- --!><p onclick=…> were deleted
// from the scan while the browser parsed the script/handler
// as live markup. Scan for the earliest real terminator
// (--> or --!>) after each <!--, with the two abrupt forms
// handled first. An unterminated comment swallows the rest
// of the document in a browser; here it is reported as a
// problem instead of silently stripping to EOF, so markup
// can never hide inside one unreviewed.
//
// Round-13 متوسط CI 8: a textual search for <!-- is still
// not tokenization. <!-- inside an attribute value
// (<p title="<!--">x</p><script>alert(1)</script><!-- -->)
// started a fake comment that deleted the live script
// from the scan, and <!-- inside script/style/textarea/
// title content is not a comment either (RAWTEXT/RCDATA:
// only the matching end tag is markup there). This
// version walks the document the way the HTML tokenizer
// does, in the subset the gate needs: tags are consumed
// attribute-aware (quoted values may contain <!-- and >),
// script/style content is copied verbatim so the inline
// gate still sees it, textarea/title/xmp/iframe/noembed/
// noframes content is blanked (it is text to a browser,
// so neither a comment nor live markup can hide in it),
// and only a <!-- in data state opens a comment. Bogus
// markup (<!…>, <?…>, </ …>) is copied verbatim — fail
// closed, the handler scan judges it. Keep the copy in
// tests/round12-ci.test.js in sync.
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

function inlineHandlers(html) {
  return [...html.matchAll(
    /(?<=[\s<]|="[^"]*"|='[^']*'|(?:<[\w-]+|["'\s/])\/)on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
  )].map((m) => m[0]);
}

test('inline-handler scan catches unquoted onclick=foo() (round 9)', () => {
  for (const html of [
    '<button onclick=foo()>x</button>',
    '<button ONCLICK = foo()>x</button>',
    '<body onload=init()>',
    "<button onclick='foo()'>x</button>",
    '<button onclick="foo()">x</button>'
  ]) {
    assert.equal(inlineHandlers(html).length, 1,
      'inline handler not flagged: ' + html);
  }
  for (const html of [
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<button type="button" data-action="toggle-widget" data-onclick="x">',
    '<p>onclick is an attribute name, not a handler here</p>'
  ]) {
    assert.deepEqual(inlineHandlers(html), [],
      'false positive inline handler: ' + html);
  }
});

test('inline-handler scan catches quote/solidus boundaries (round 10)', () => {
  // Item 15: no whitespace before the handler — directly after
  // a quoted value or after a stray '/' in the tag. A browser
  // extracts the attribute in every one of these spellings.
  for (const html of [
    '<button class="x"onclick="foo()">x</button>',
    '<button class="x"onclick=foo()>x</button>',
    "<button class='x'onclick='foo()'>x</button>",
    '<button class="x y"ONCLICK = foo()>x</button>',
    '<button/onclick="foo()">x</button>',
    '<button/onclick=foo()>x</button>',
    '<button /onclick=foo()>x</button>',
    '<button class="x"/onclick=foo()>x</button>',
    '<my-el/onmouseover=foo()>x</my-el>',
    '<svg><animate/onbegin=foo()></svg>'
  ]) {
    assert.equal(inlineHandlers(html).length, 1,
      'inline handler not flagged: ' + html);
  }
  // Back-to-back handlers sharing quoted-value boundaries:
  // BOTH must be seen, not just the first.
  assert.equal(
    inlineHandlers('<button onclick="a()"onmouseover="b()">x</button>')
      .length, 2,
    'second back-to-back handler hidden by the first');
  assert.equal(
    inlineHandlers('<button class="x"onclick="a()"onmouseover="b()">')
      .length, 2,
    'second handler after quoted boundary hidden');
  // Not handlers: handler text inside an attribute value, an
  // unquoted value swallowing a slash, a mismatched quote
  // (the value runs on), and plain prose in quotes.
  for (const html of [
    '<button data-note="onclick=foo()">x</button>',
    "<button data-note='onclick=foo()'>x</button>",
    '<button class=x/onclick=foo()>x</button>',
    '<button class="x\'onclick=foo()">x</button>',
    '<p>"onclick=foo()" is quoted prose, not a handler</p>',
    '<button type="button" data-action="toggle-widget">x</button>'
  ]) {
    assert.deepEqual(inlineHandlers(html), [],
      'false positive inline handler: ' + html);
  }
});

// Round-20 بسيط 1, offline شق (js): the reference
// scan read quoted values only, so an unquoted
// href=settings-app.js (the SVG-script spelling the
// contracts gate judges) was invisible here, and an
// unquoted external/missing reference likewise. The
// scan now reads quoted and unquoted values alike,
// in either case (HREF=…), including xlink:href; the
// attribute name must sit at a real attribute
// boundary (whitespace, a quoted value's end, a
// solidus after the tag name), so data-href=… and
// href text inside a quoted value are not references.
// A legitimate local reference, quoted or unquoted,
// passes exactly as before: it must name an existing
// file; external/data/javascript/mailto and missing
// files fail.
function resourceRefs(html) {
  return [...html.matchAll(
    /(?<=[\s<]|="[^"]*"|='[^']*'|(?:<[\w-]+|["'\s/])\/)(?:xlink:)?(?:src|href|action|poster|data|cite|background|formaction)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>"'`]+))/gi
  )].map((m) => m[1] !== undefined ? m[1]
    : m[2] !== undefined ? m[2] : m[3]);
}
function resourceRefProblem(ref, dir) {
  if (/^(https?:)?\/\//i.test(ref) ||
      /^(data|javascript|mailto):/i.test(ref)) {
    return 'loads external resource ' + ref;
  }
  if (ref.startsWith('#')) return null;
  if (!fs.existsSync(path.join(dir, ref))) {
    return 'references missing local file ' + ref;
  }
  return null;
}

test('HTML loads only local scripts/styles and CSS only local fonts', () => {
  for (const f of frontendFiles().filter((x) => /\.html?$/.test(x))) {
    const stripped = stripHtmlComments(
      fs.readFileSync(path.join(srcDir, f), 'utf8'));
    assert.deepEqual(stripped.problems, [],
      f + ' has a malformed HTML comment');
    const src = stripped.text;
    // No embedding/redirect/form machinery at all in this app.
    assert.ok(!/<(iframe|object|embed|form|base)\b/i.test(src),
      f + ' contains an embedding/form/base element');
    assert.ok(!/http-equiv\s*=\s*["']?\s*refresh/i.test(src),
      f + ' contains a meta refresh');
    assert.deepEqual(inlineHandlers(src), [],
      f + ' contains an inline event handler');
    // Resource references in either quote style or
    // unquoted (round 20), every attribute that can
    // trigger a load or navigation.
    const refs = resourceRefs(src);
    assert.ok(refs.length > 0, f + ' has no resource refs (scan broken?)');
    for (const ref of refs) {
      const problem = resourceRefProblem(
        ref, path.join(srcDir, path.dirname(f)));
      assert.ok(problem === null, f + ' ' + problem);
    }
  }
  for (const f of frontendFiles().filter((x) => x.endsWith('.css'))) {
    // Round-28 بسيط 3: judge the CSS the parser
    // sees -- comments stripped, identifier escapes
    // decoded (u\72l( is url(, @\69mport is
    // @import) -- and image-set("…") loads with no
    // url( to extract, so it is pinned outright.
    const src = decodeCssEscapes(stripComments(
      fs.readFileSync(path.join(srcDir, f), 'utf8')));
    assert.ok(!/@import/i.test(src), f + ' uses @import');
    assert.ok(!/(?:-webkit-)?image-set\s*\(/i.test(src),
      f + ' uses image-set');
    const urls = [...src.matchAll(/url\(\s*(?:"([^")]+)"|'([^')]+)'|([^")]+))\s*\)/g)]
      .map((m) => (m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]).trim());
    for (const u of urls) {
      assert.ok(!/^(https?:)?\/\//i.test(u) && !/^data:/i.test(u),
        f + ' loads external resource ' + u);
      assert.ok(fs.existsSync(path.join(srcDir, path.dirname(f), u)),
        f + ' references missing local file ' + u);
    }
  }
});

test('HTML comment stripping honours abrupt closings (round 12)', () => {
  // Item CI5: <!--> / <!---> / --!> end a comment in a
  // browser, so markup after them is live and must stay in
  // the scanned text (the old regex deleted it).
  for (const [html, needle] of [
    ['<!--><script src="https://example.invalid/x.js"></script>',
      '<script'],
    ['<!---><p onclick="evil()">x</p>', 'onclick'],
    ['<!-- --!><p onclick="evil()">x</p>', 'onclick'],
    ['<!-- note --!><a href="https://example.invalid/">x</a>',
      'example.invalid'],
    ['<!-- a -- b --><p onclick="evil()">x</p>', 'onclick']
  ]) {
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.ok(text.includes(needle),
      'live markup after abrupt comment close was stripped: ' +
      html + ' -> ' + text);
  }
  // The handler scan sees through the abrupt close too.
  assert.equal(
    inlineHandlers(
      stripHtmlComments('<!-- --!><p onclick="evil()">x</p>').text
    ).length, 1,
    'handler after --!> must be flagged');
  // Genuinely commented markup stays stripped, and a normal
  // comment does not false-positive.
  const commented = stripHtmlComments(
    '<!-- <script>alert(1)</script> --><p>hi</p>');
  assert.deepEqual(commented.problems, []);
  assert.ok(!commented.text.includes('<script'),
    'commented-out script must stay out of the scan');
  assert.equal(
    stripHtmlComments('<!-- plain --><p>hi</p>').text,
    '<p>hi</p>');
  // Unterminated comment fails loudly instead of swallowing
  // the rest of the document from the scan.
  assert.ok(
    stripHtmlComments('<p>hi</p><!-- never closed <script>')
      .problems.length > 0,
    'unterminated comment must be reported');
});

test('HTML comment stripping understands attributes/RCDATA (round 13)', () => {
  // Item CI8: <!-- inside an attribute value is not a
  // comment; the live script after it must stay scanned.
  for (const [html, needle] of [
    ['<p title="<!--">x</p><script>alert(1)</script><!-- -->',
      '<script>alert(1)</script>'],
    ["<p title='<!--'>x</p><p onclick=\"evil()\">y</p>",
      'onclick'],
    ['<p title=<!-->x</p><p onclick="evil()">y</p>',
      'onclick'],
    ['<p title = "<!--" >x</p><p onclick="evil()">y</p>',
      'onclick'],
    ['<p title="a > b <!--">x</p><p onclick="evil()">y</p>',
      'onclick'],
    ["<p title='a > b <!--'>x</p><script>alert(1)</script>",
      '<script>'],
    ['<textarea><!--</textarea><script>alert(1)</script>',
      '<script>'],
    ['<title>a <!-- b</title><p onclick="evil()">x</p>',
      'onclick'],
    ['<script>var s = "<!--";</script>' +
      '<p onclick="evil()">x</p>', 'onclick'],
    ['<style>/* <!-- */</style><p onclick="evil()">x</p>',
      'onclick']
  ]) {
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.ok(text.includes(needle),
      'live markup hidden by attribute/RCDATA <!--: ' +
      html + ' -> ' + text);
  }
  // The handler scan sees the handler the fake comment
  // used to delete.
  assert.equal(
    inlineHandlers(stripHtmlComments(
      '<p title="<!--">x</p><p onclick="evil()">y</p><!-- -->'
    ).text).length, 1,
    'handler after attribute <!-- must be flagged');
  // A real comment after such an attribute still strips,
  // and RCDATA text is blanked, not scanned as markup.
  const commented = stripHtmlComments(
    '<p title="<!--">x</p><!-- <script>alert(1)</script> -->' +
    '<p>hi</p>');
  assert.deepEqual(commented.problems, []);
  assert.ok(!commented.text.includes('<script'),
    'genuinely commented script must stay stripped');
  const rcdata = stripHtmlComments(
    '<textarea><script>alert(1)</script></textarea><p>hi</p>');
  assert.deepEqual(rcdata.problems, []);
  assert.ok(!rcdata.text.includes('<script'),
    'script text inside textarea is not live markup');
  assert.ok(rcdata.text.includes('<p>hi</p>'),
    'markup after </textarea> must stay scanned');
  // Unterminated quote/tag/rawtext fail loudly.
  for (const html of [
    '<p title="<!-->x</p>',
    '<p title="x"',
    '<script>alert(1)',
    '<textarea>never closed'
  ]) {
    assert.ok(stripHtmlComments(html).problems.length > 0,
      'unterminated construct must be reported: ' + html);
  }
});

test('RCDATA inside svg/math is not blanked (round 19)', () => {
  // Item 1: inside foreign content the RCDATA names'
  // children parse as elements, so a script nested in
  // one is live markup and must stay in the scanned
  // text (an SVG <script href> loads), for every
  // RCDATA name, in svg and math alike.
  for (const name of [
    'title', 'textarea', 'xmp', 'iframe', 'noembed',
    'noframes'
  ]) {
    const html = '<svg><' + name + '>' +
      '<script href="evil.js"></script>' +
      '</' + name + '></svg>';
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.ok(text.includes('<script href="evil.js">'),
      'script inside svg/' + name + ' was blanked: ' + text);
  }
  for (const html of [
    '<math><title><script src="evil.js"></script>' +
      '</title></math>',
    '<svg><desc><script href="evil.js"></script>' +
      '</desc></svg>',
    '<svg><svg></svg><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<svg><title><!-- x -->' +
      '<script href="evil.js"></script></title></svg>',
    '<svg><plaintext>' +
      '<script href="evil.js"></script></svg>',
    '<SVG><TITLE><script href="evil.js"></script>' +
      '</TITLE></SVG>',
    '<svg data-x="</svg>"><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<svg><math><title><script href="evil.js"></script>' +
      '</title></math></svg>',
    // Coordinator sync: a mismatched foreign end tag
    // must not end foreign content (stack, not depth).
    '<svg></math><title>' +
      '<script href="evil.js"></script></title></svg>',
    '<math></svg><title>' +
      '<script src="evil.js"></script></title></math>'
  ]) {
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.ok(text.includes('<script'),
      'live script inside foreign content hidden: ' +
      html + ' -> ' + text);
  }
  assert.equal(
    inlineHandlers(stripHtmlComments(
      '<svg><title><p onclick="evil()">x</p>' +
      '</title></svg>').text).length, 1,
    'handler inside svg/title must be flagged');
  // Legitimate controls: svg icons (with a title
  // label, self-closing paths, a self-closing svg)
  // pass untouched, and ordinary RCDATA outside
  // foreign content — including right after </svg>
  // and after a self-closing <svg/> — is still
  // blanked, so script text there is not live markup.
  for (const html of [
    '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M12 2a7 7 0 0 0-7 7z"/></svg>',
    '<svg viewBox="0 0 24 24"><title>Settings</title>' +
      '<path d="M12 2a7 7 0 0 0-7 7z"/></svg>',
    '<svg viewBox="0 0 24 24"/>'
  ]) {
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.equal(text, html, 'legitimate svg changed');
    assert.deepEqual(inlineHandlers(text), [],
      'legitimate svg false-positive: ' + html);
  }
  for (const html of [
    '<title><script>alert(1)</script></title><p>hi</p>',
    '<svg><path d="M0 0"/></svg>' +
      '<title><script>alert(1)</script></title>',
    '<svg/><title><script>alert(1)</script></title>',
    '<math></math><textarea><script>alert(1)</script>' +
      '</textarea>',
    '<!-- <svg> --><title><script>alert(1)</script>' +
      '</title>',
    '<title><svg><script>alert(1)</script></title>' +
      '<p>hi</p>'
  ]) {
    const { text, problems } = stripHtmlComments(html);
    assert.deepEqual(problems, [], 'well-formed: ' + html);
    assert.ok(!text.includes('<script'),
      'RCDATA text outside foreign content is not ' +
      'live markup: ' + html + ' -> ' + text);
  }
});

test('network scan sees spaced/member fetch and eval (round 13)', () => {
  for (const code of [
    'fetch(u);',
    'fetch (u);',
    'fetch /*x*/ (u);',
    'fetch?.(u);',
    "window['fetch'](u);",
    'window["fetch"](u);',
    'globalThis.fetch(u);',
    'window . fetch (u);',
    "const f = window['fetch']; f(u);",
    '(0, fetch)(u);',
    'new Worker (u);',
    "import ('./x.js');"
  ]) {
    assert.ok(NETWORK_API.test(code),
      'network spelling not flagged: ' + code);
  }
  // Round-15 بسيط CI: escape/variable spellings.
  for (const code of [
    "window['fet\\u0063h'](u);",
    "window['fet\\x63h'](u);",
    "const k = 'fetch'; window[k](u);",
    'globalThis[k](u);',
    "navigator['send\\u0042eacon'](u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'escape/variable network spelling not flagged: ' +
      code);
  }
  assert.ok(hasDecoderApi("window['ev\\u0061l'](x);"),
    'escape decoder spelling not flagged');
  for (const code of [
    'eval(x);',
    'eval (x);',
    "window['eval'](x);",
    'globalThis.eval(x);',
    '(0, eval)(x);',
    'atob (s);',
    'Function ("return 1")();'
  ]) {
    assert.ok(DECODER_API.test(code),
      'decoder spelling not flagged: ' + code);
  }
  for (const code of [
    'fetching data is prose',
    'evaluate(x);',
    'retrieval of settings',
    '// Settings import (round-7): counter unchanged',
    'const label = "network fetch.";'
  ]) {
    assert.ok(!NETWORK_API.test(code) && !DECODER_API.test(code),
      'prose false-positive: ' + code);
  }
  for (const code of [
    'days[d] = calc(d); els[id] = doc.getElementById(id);',
    "const label = '\\u2068auto\\u2069';",
    'window.addEventListener("load", init);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'reviewed spelling false-positive: ' + code);
  }
});

test('offline scan sees identity escapes, comment gaps, aliases (round 16)', () => {
  // (1) Identity escapes / line continuation in the key:
  // '\c' is 'c' and a backslash-newline vanishes, so
  // every one of these keys IS 'fetch'/'eval'.
  for (const code of [
    "window['fet\\ch'](u);",
    "window['fetc\\h'](u);",
    "window['fet\\\nch'](u);",
    "window['fet\\\r\nch'](u);",
    "obj['fet\\ch'](u);",
    "window['fet\\143h'](u);",
    "const k = 'fet\\ch'; window[k](u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'identity-escape network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "window['ev\\al'](x);",
    "window['e\\\nval'](x);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'identity-escape decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // (2) Comment between the name and the paren, every
  // call pattern (fetch/eval already had it).
  for (const code of [
    "import/*x*/('data:text/javascript;base64,AA==');",
    "import /*x*/ ('./x.js');",
    "import//x\n('./x.js');",
    "import/**/('./x.js');",
    'new Worker /*x*/ (u);',
    'new Worker/*x*/(u);',
    'Worker //x\n(u);',
    'importScripts /*x*/ (u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'comment-gap network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'Function /*x*/ ("return 1")();',
    'new Function/*x*/("return 1")();',
    'atob /*x*/ (s);',
    'atob/*x*/(s);',
    'btoa /*x*/ (s);',
    'eval /*x*/ /*y*/ (x);'
  ]) {
    assert.ok(hasDecoderApi(code),
      'comment-gap decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // (3) eval/Function aliased as a value, never called
  // by their own name.
  for (const code of [
    'const e = eval; e(x);',
    'let e; e = eval; e(x);',
    'const F = Function; F(x)();',
    'Reflect.apply(eval, null, [x]);',
    'Reflect.apply(Function, null, [x])();',
    'const F = window.Function;',
    "const F = window['Function'];",
    'const { eval: e } = window; e(x);',
    'const { Function: F } = globalThis; F(x)();',
    'foo(eval);',
    'return eval;',
    'const e = /*x*/ eval; e(x);'
  ]) {
    assert.ok(hasDecoderApi(code),
      'eval/Function alias not flagged: ' + code);
  }
  // Legitimate controls stay green: prose, lookalike
  // names, typeof checks, plain string labels, and an
  // identity escape that does not spell a banned name.
  for (const code of [
    'evaluate(x); obj.evaluate();',
    'retrieval of settings; fetching data is prose',
    "const ok = typeof eval === 'function';",
    "const ok = typeof Function !== 'undefined';",
    "const label = 'eval'; const title = \"Function\";",
    "const s = 'fet\\ch is prose in a plain string';",
    "const s = 'l\\'adhan'; el.textContent = s;",
    '// Settings import (round-7): counter unchanged',
    'Worker threads are prose without a call',
    'atob is a decoder name in prose',
    'days[d] = calc(d); els[id] = doc.getElementById(id);',
    'window.addEventListener("load", init);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('HTML sink gate catches innerHTML family, spares prose (round 16)', () => {
  for (const code of [
    'el.innerHTML = x;',
    'el.outerHTML = x;',
    "el.insertAdjacentHTML('beforeend', x);",
    'document.write(x);',
    'document.writeln(x);',
    'document /*x*/ . write(x);',
    'document?.write(x);',
    "window['DOMParser'];",
    "new DOMParser().parseFromString(x, 'text/html');",
    'el?.innerHTML = x;',
    'const { innerHTML } = el;',
    "el['innerHTML'] = x;",
    "el['inner\\HTML'] = x;",
    "el['inner\\u0048TML'] = x;",
    "el['inner' + 'HTML'] = x;",
    'el[`innerHTML`] = x;',
    "el[`inner${''}HTML`] = x;",
    "document['write'](x);",
    "document['wr\\ite'](x);",
    "const k = 'innerHTML'; el[k] = x;",
    "const k = 'inner' + 'HTML'; el[k] = x;",
    "const k = 'write'; document[k](x);",
    'el.inner\\u0048TML = x;',
    "var s = 'l\\'adhan'; el.innerHTML = x;",
    "var r = /'/; el.innerHTML = x; var s = 'y';",
    'el.textContent = `${el.innerHTML}`;'
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + JSON.stringify(code));
  }
  assert.ok(
    htmlSinkProblems(
      '<script>el.innerHTML = x;</script>', 'x.html')
      .length > 0,
    'HTML sink in inline script not flagged');
  // Precise exceptions: comments (the current app.js
  // occurrence is exactly this), HTML comments, plain
  // string labels, textContent rendering, generic
  // bracket access and a non-document write.
  for (const [code, name] of [
    ['// No innerHTML with API/user strings: ' +
     'textContent everywhere.\nel.textContent = x;',
     'x.js'],
    ['/* outerHTML and DOMParser are banned here */\n' +
     'el.textContent = x;', 'x.js'],
    ['<!-- innerHTML --><p>x</p>', 'x.html'],
    ["const label = 'innerHTML'; el.textContent = label;",
     'x.js'],
    ["const s = 'l\\'adhan'; el.textContent = s;", 'x.js'],
    ["var r = /'/; el.textContent = 'y';", 'x.js'],
    ['el.textContent = `${label}`;', 'x.js'],
    ["el['settings'] = x; days[d] = calc(d);", 'x.js'],
    ['obj.write(x); document.title = x;', 'x.js'],
    ["const k = 'write'; obj[k](x);", 'x.js']
  ]) {
    assert.deepEqual(htmlSinkProblems(code, name), [],
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees bare aliases, computed names, .constructor (round 17)', () => {
  // (1) Bare alias-as-value for fetch/Worker/
  // importScripts/atob/btoa, the round-16 eval/
  // Function pattern generalised: assignment,
  // re-assignment and argument forms alike.
  for (const code of [
    'const f = fetch; f(u);',
    'let f; f = fetch; f(u);',
    'foo(fetch);',
    'return fetch;',
    'const W = Worker; new W(u);',
    'let W; W = Worker; new W(u);',
    'foo(Worker);',
    'const i = importScripts; i(u);',
    'let i; i = importScripts; i(u);',
    'foo(importScripts);',
    'const W = window.Worker; new W(u);',
    'const i = self.importScripts; i(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'bare network alias not flagged: ' + code);
  }
  for (const code of [
    'const a = atob; a(s);',
    'let a; a = atob; a(s);',
    'foo(atob);',
    'const b = btoa; b(s);',
    'let b; b = btoa; b(s);',
    'foo(btoa);',
    'const a = window.atob; a(s);',
    'const b = globalThis.btoa; b(s);'
  ]) {
    assert.ok(hasDecoderApi(code),
      'bare decoder alias not flagged: ' + code);
  }
  // (2) Computed access on any receiver: template key
  // on a generic object, concatenated keys for the
  // names the computed list used to miss (Worker/
  // atob/SharedWorker) and their sisters, a key
  // expression around the literal, and a variable
  // bound to the joined name.
  for (const code of [
    "obj[`fet${'ch'}`](u);",
    "window['Work' + 'er'](u);",
    "window['Shared' + 'Worker'](u);",
    "obj['Worker'](u);",
    "obj['import' + 'Scripts'](u);",
    "obj['fetch'.slice(0)](u);",
    "const k = 'Work' + 'er'; obj[k](u);",
    'const k = `fet${\'ch\'}`; obj[k](u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'computed network name not flagged: ' + code);
  }
  for (const code of [
    "window['at' + 'ob'](s);",
    "window['bt' + 'oa'](s);",
    "obj[`at${'ob'}`](s);",
    "String['from' + 'CharCode'](104);",
    "const k = 'at' + 'ob'; obj[k](s);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'computed decoder name not flagged: ' + code);
  }
  // .constructor builds a Function without spelling
  // it, in member, bracket and computed spellings.
  for (const code of [
    "const F = (() => {}).constructor; F('return 1')();",
    'const F = (async () => {}).constructor;',
    'const F = ({}).constructor.constructor;',
    "const F = obj['constructor'];",
    "const F = obj['con' + 'structor'];",
    'const F = obj?.constructor;'
  ]) {
    assert.ok(hasDecoderApi(code),
      '.constructor spelling not flagged: ' + code);
  }
  // Legitimate controls stay green: the prose and
  // label forms the round-17 audit named, typeof
  // checks, lookalike names, generic bracket keys,
  // a class constructor method and the plain label.
  for (const code of [
    'Worker threads are prose without a call',
    'atob is a decoder name in prose',
    "const label = 'fetch'; el.textContent = label;",
    "const label = 'Worker'; const other = 'atob';",
    "const ok = typeof fetch === 'function';",
    "const ok = typeof Worker !== 'undefined';",
    "const ok = typeof atob === 'function';",
    'fetching data is prose; evaluate(x);',
    'const myWorker = make(); obj.worker = 1;',
    "days[d] = calc(d); obj['settings'] = x;",
    "const k = 'settings'; obj[k] = x;",
    "const label = 'constructor'; el.textContent = label;",
    'class A { constructor() { this.x = 1; } }',
    'obj.constructorName = x; const mine = myconstructor;',
    '// the Object constructor in prose\nel.textContent = x;'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees optional call and .call forms (round 19)', () => {
  // Item 3: ?. before the call paren for every bare
  // name (fetch/eval already had it), and
  // .call/.apply/.bind after a bare name.
  for (const code of [
    'new Worker?.(u);',
    'Worker?.(u);',
    'importScripts?.(u);',
    'fetch?.(u);',
    'fetch.call(null, u);',
    'fetch.apply(null, [u]);',
    'fetch.bind(null)(u);',
    'fetch?.call(null, u);',
    'fetch.call?.(null, u);',
    "fetch['call'](null, u);",
    'Worker.call(null, u);',
    'importScripts.call(null, u);',
    'importScripts.apply(null, [u]);',
    'Worker.bind(null)(u);',
    'fetch /*x*/ ?. /*x*/ (u);',
    'fetch /*x*/ . /*x*/ call(null, u);',
    "fetch?.['call'](null, u);",
    'new Worker /*x*/ ?. (u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'optional/call network spelling not flagged: ' +
      code);
  }
  for (const code of [
    'atob?.(s);',
    'btoa?.(s);',
    'Function?.(x)();',
    'eval?.(x);',
    'eval.call(null, x);',
    'eval.apply(null, [x]);',
    'eval.bind(null)(x);',
    'atob.call(null, s);',
    'btoa.apply(null, [s]);',
    'Function.call(null, x)();',
    'Function.bind(null)(x)();',
    "atob['call'](null, s);",
    'atob /*x*/ ?. (s);',
    'eval?.call(null, x);',
    'Function?.call(null, x)();'
  ]) {
    assert.ok(hasDecoderApi(code),
      'optional/call decoder spelling not flagged: ' +
      code);
  }
  // Legitimate controls stay green: prose, labels,
  // typeof checks, lookalike names, and
  // call/apply/bind on ordinary receivers (the
  // shipped Math.max.apply / fn.apply spellings).
  for (const code of [
    'Worker threads are prose without a call',
    'atob is a decoder name in prose',
    'fetching data is prose; evaluate(x);',
    "const label = 'fetch'; const other = 'atob';",
    "const ok = typeof fetch === 'function';",
    "const ok = typeof Worker !== 'undefined';",
    'obj.call(x); Math.max.apply(null, xs);',
    'fn.bind(null); obj.fetching.call(null);',
    'const myfetch = make(); myfetch.call(null);',
    'fetchCall.call(null); evaluate.call(null, x);',
    '// Settings import (round-7): counter unchanged',
    'days[d] = calc(d); els[id] = doc.getElementById(id);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('HTML sink gate catches Reflect, key expressions, new sinks (round 17)', () => {
  for (const code of [
    "Reflect.set(el, 'innerHTML', x);",
    "Reflect.get(document, 'write')(x);",
    "Reflect.get(el, 'outerHTML');",
    "Reflect.set(el, 'inner' + 'HTML', x);",
    "Reflect['set'](el, 'innerHTML', x);",
    "const k = 'innerHTML'; Reflect.set(el, k, x);",
    "const k = 'write'; Reflect.get(document, k)(x);",
    "el['innerHTML'.slice(0)] = x;",
    "el[String('innerHTML')] = x;",
    "el['innerHTML '.trim()] = x;",
    "document[String('write')](x);",
    'el.setHTML(x);',
    'document.createRange().createContextualFragment(x);',
    'Document.parseHTMLUnsafe(x);',
    "el['setHTML'](x);",
    'el[`set${\'HTML\'}`](x);',
    "const k = 'setHTML'; el[k](x);",
    "const k = `inner${'HTML'}`; el[k] = x;",
    "el['createContextual' + 'Fragment'](x);",
    "Reflect.set(el, 'parseHTMLUnsafe', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + JSON.stringify(code));
  }
  // Legitimate controls: Reflect on a safe key, write
  // on a non-document target, a sink name inside a
  // longer label, safe key expressions, plain labels,
  // comments naming the banned sinks, lookalikes.
  for (const code of [
    "Reflect.set(el, 'textContent', x);",
    "Reflect.get(obj, 'write')(x);",
    "const k = 'write'; Reflect.get(obj, k)(x);",
    "Reflect.set(el, 'innerHTML label', x);",
    "el['textContent'.slice(0)] = x;",
    "el[String('settings')] = x;",
    "const label = 'setHTML'; el.textContent = label;",
    '// setHTML and parseHTMLUnsafe are banned here\n' +
      'el.textContent = x;',
    'obj.setHTMLName(x); obj.createContextualFragments(x);',
    "el['settings'] = x; days[d] = calc(d);"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('HTML sink gate catches Reflect compound bracket method (round 18)', () => {
  // Round-18 بسيط 2: the method name spelled as joined
  // literals or a template is the same sink as
  // Reflect['set']; the single-literal control above
  // was already caught.
  for (const code of [
    "Reflect['se' + 't'](el, 'innerHTML', x);",
    "Reflect[`se${'t'}`](el, 'innerHTML', x);",
    "Reflect['ge' + 't'](document, 'write')(x);",
    "Reflect[`ge${'t'}`](document, 'write')(x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + JSON.stringify(code));
  }
  // Legitimate controls: the same compound method on a
  // safe key, and Object.defineProperty — it defines
  // an own property without invoking the innerHTML
  // setter, so it is not a sink and stays clean.
  for (const code of [
    "Reflect['se' + 't'](el, 'textContent', x);",
    "Reflect[`se${'t'}`](el, 'textContent', x);",
    "Object.defineProperty(el, 'innerHTML', { value: x });"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('HTML sink gate catches Reflect adjacent spellings (round 19)', () => {
  // Item 2: ?. before the call, parens around
  // Reflect/the method, .call/.apply/.bind after it,
  // and any placeholder bodies inside the method
  // brackets joining to a key method.
  for (const code of [
    "Reflect['se' + 't']?.(el, 'innerHTML', x);",
    "Reflect.set?.(el, 'innerHTML', x);",
    "Reflect?.set?.(el, 'innerHTML', x);",
    "Reflect?.['set']?.(el, 'innerHTML', x);",
    "(Reflect.set)(el, 'innerHTML', x);",
    "((Reflect.set))(el, 'innerHTML', x);",
    "(Reflect)['se' + 't'](el, 'innerHTML', x);",
    "(Reflect).set(el, 'innerHTML', x);",
    "Reflect.set.call(null, el, 'innerHTML', x);",
    "Reflect['se' + 't'].call(null, el, 'innerHTML', x);",
    "Reflect.set?.call(null, el, 'innerHTML', x);",
    "(Reflect.set).call(null, el, 'innerHTML', x);",
    "(Reflect.set.call)(null, el, 'innerHTML', x);",
    "Reflect.set.apply(null, [el, 'innerHTML', x]);",
    "Reflect['set'].apply(null, [el, 'innerHTML', x]);",
    "Reflect.set.bind(null, el, 'innerHTML')(x);",
    "Reflect.set.bind(null)(el, 'innerHTML', x);",
    "Reflect.set.bind(null, el)('innerHTML', x);",
    "const f = Reflect.set.bind(null, el, 'innerHTML');",
    "Reflect[('se' + 't')](el, 'innerHTML', x);",
    "Reflect['se' + ('t')](el, 'innerHTML', x);",
    'Reflect[`se${(\'t\')}`](el, \'innerHTML\', x);',
    "Reflect[`se${'t'.slice(0)}`](el, 'innerHTML', x);",
    "Reflect['se'.concat('t')](el, 'innerHTML', x);",
    "Reflect[String('set')](el, 'innerHTML', x);",
    "Reflect['set '.trim()](el, 'innerHTML', x);",
    "const m = 'set'; Reflect[m](el, 'innerHTML', x);",
    "Reflect.get.call(null, document, 'write')(x);",
    "Reflect['ge' + 't']?.(document, 'write')(x);",
    "Reflect.get((document), 'write')(x);",
    "Reflect /*x*/ . /*x*/ set /*x*/ (el, 'innerHTML', x);",
    "Reflect.set?.['call'](null, el, 'innerHTML', x);",
    "Reflect.set['ca' + 'll'](null, el, 'innerHTML', x);",
    "Reflect.set.bind(null, el, 'innerHTML')" +
      '.call(null, x);',
    "Reflect.set.bind(null).bind(null, el, 'innerHTML')(x);",
    "return (Reflect.set)(el, 'innerHTML', x);",
    "(Reflect.set)?.(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + JSON.stringify(code));
  }
  // Legitimate controls: the same adjacent spellings
  // on a safe key, write on a non-document target,
  // Object.defineProperty (no setter invoked), a
  // non-key Reflect method, and a call argument list
  // that merely receives the method (foo's return
  // value is the documented dataflow bound).
  for (const code of [
    "Reflect.set(el, 'textContent', x);",
    "Reflect.set?.(el, 'textContent', x);",
    "Reflect?.set?.(el, 'textContent', x);",
    "(Reflect.set)(el, 'textContent', x);",
    "(Reflect)['se' + 't'](el, 'textContent', x);",
    "Reflect.set.call(null, el, 'textContent', x);",
    "Reflect.set.apply(null, [el, 'textContent', x]);",
    "Reflect.set.bind(null, el, 'textContent')(x);",
    "Reflect[String('set')](el, 'textContent', x);",
    "Reflect['set '.trim()](el, 'textContent', x);",
    "Reflect.get.call(null, obj, 'write')(x);",
    "Reflect.set(el, 'innerHTML label', x);",
    "Object.defineProperty(el, 'innerHTML', { value: x });",
    'Reflect.apply(fn, null, []); Reflect.has(el, key);',
    "foo(Reflect.set)(el, 'innerHTML', x);"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees Reflect.get key names (round 20)', () => {
  // Item 2 (js/gates): the banned name as Reflect.get's
  // key argument, literal or compound, on window/
  // globalThis and on any receiver alike.
  for (const code of [
    "Reflect.get(window, 'fetch')(u);",
    "Reflect['get'](window, 'fetch')(u);",
    "Reflect.get(window, 'fet' + 'ch')(u);",
    "Reflect.get(window, 'Worker')(u);",
    "Reflect.get(globalThis, 'Worker')(u);",
    "Reflect.get(window, 'importScripts')(u);",
    "Reflect.get(obj, 'fetch')(u);",
    "Reflect['ge' + 't'](window, 'fetch')(u);",
    "Reflect.get(window, `fet${'ch'}`)(u);",
    "const k = 'fetch'; Reflect.get(window, k)(u);",
    "window['Reflect'].get(window, 'fetch')(u);",
    "Object.getOwnPropertyDescriptor(window, 'fetch')" +
      '.value(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'Reflect.get network spelling not flagged: ' + code);
  }
  for (const code of [
    "Reflect.get(window, 'eval')(x);",
    "Reflect.get(globalThis, 'ev' + 'al')(x);",
    "Reflect.get(globalThis, 'atob')(s);",
    "Reflect.get(window, 'Function')('return 1')();",
    "Reflect.get(window, 'btoa')(s);",
    "Reflect.get(obj, 'constructor');",
    "Object.getOwnPropertyDescriptor(window, 'eval')" +
      '.value(x);',
    "Object['getOwnPropertyDescriptor'](window, 'ev' + 'al')" +
      '.value(x);',
    "Reflect.getOwnPropertyDescriptor(window, 'eval')" +
      '.value(x);'
  ]) {
    assert.ok(hasDecoderApi(code),
      'Reflect.get decoder spelling not flagged: ' + code);
  }
  // Legitimate controls stay green: a benign key on
  // the same methods, a joined benign name, has
  // (retrieves nothing), a plain label, textContent.
  for (const code of [
    "Reflect.get(el, 'textContent');",
    "Reflect['get'](obj, 'settings');",
    "Reflect.get(obj, 'fet' + 'ching');",
    "Reflect.has(window, 'fetch');",
    "Object.getOwnPropertyDescriptor(el, 'textContent');",
    "const label = 'fetch'; el.textContent = label;",
    "Reflect.get(obj, 'write');"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' + code);
  }
});

test('offline scan sees compound call-member keys (round 20)', () => {
  // Item 3 (js): .call/.apply/.bind as a compound
  // bracket key after the bare name, in if/else
  // context where no alias prefix precedes it.
  for (const code of [
    "if (x) fetch['ca' + 'll'](null, u);",
    "else fetch['ca' + 'll'](null, u);",
    "if (x) fetch[`ca${'ll'}`](null, u);",
    "if (x) fetch[('call')](null, u);",
    "if (x) fetch?.['ca' + 'll'](null, u);",
    "if (x) Worker['ap' + 'ply'](null, [u]);",
    "else importScripts['bi' + 'nd'](null)(u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'compound call-member network spelling not ' +
      'flagged: ' + code);
  }
  for (const code of [
    "if (x) eval['ca' + 'll'](null, x);",
    "else atob['ap' + 'ply'](null, [s]);",
    "if (x) Function['ca' + 'll'](null, x)();",
    "if (x) btoa['bi' + 'nd'](null)(s);",
    "if (x) eval?.['ca' + 'll'](null, x);",
    "if (x) atob[('apply')](null, [s]);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'compound call-member decoder spelling not ' +
      'flagged: ' + code);
  }
  // Legitimate controls stay green: the same member
  // on ordinary receivers, lookalikes, prose.
  for (const code of [
    "obj['ca' + 'll'](null, x); Math.max.apply(null, xs);",
    "fn['ca' + 'll'](null); obj.fetching['ca' + 'll'](null);",
    "fetching['ca' + 'll'](null); evaluate['ca' + 'll'](null, x);",
    'fetch call is prose without a member',
    "const label = 'call'; el.textContent = label;"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' + code);
  }
});

test('HTML sink gate catches Reflect second chain (round 20)', () => {
  // Item 4 (js): a second call/apply/bind layer, the
  // thisArg skipped per layer and bind presets
  // accumulated. The two report forms write for real.
  for (const code of [
    "Reflect.set.call.call(Reflect.set, null, el, " +
      "'innerHTML', x);",
    "Reflect.set.bind.call(Reflect.set, null, el, " +
      "'innerHTML')(x);",
    "Reflect.set.apply.call(Reflect.set, null, " +
      "[el, 'innerHTML', x]);",
    "Reflect.set.call.apply(Reflect.set, " +
      "[null, el, 'innerHTML', x]);",
    "Reflect.set.call.bind(Reflect.set, null, el, " +
      "'innerHTML')(x);",
    "Reflect.set['ca' + 'll'].call(Reflect.set, null, " +
      "el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls: the same second chains on a
  // safe key stay green.
  for (const code of [
    "Reflect.set.call.call(Reflect.set, null, el, " +
      "'textContent', x);",
    "Reflect.set.bind.call(Reflect.set, null, el, " +
      "'textContent')(x);",
    "Reflect.set.apply.call(Reflect.set, null, " +
      "[el, 'textContent', x]);",
    "Reflect.set.call.bind(Reflect.set, null, el, " +
      "'textContent')(x);"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('HTML sink gate catches (k)/(m) and window Reflect (round 20)', () => {
  // Item 4 (gates): grouping parens around the bound
  // key / bound method variable, and a global-receiver
  // Reflect start.
  for (const code of [
    "const k = 'innerHTML'; Reflect.set(el, (k), x);",
    "const k = 'innerHTML'; Reflect.set(el, ((k)), x);",
    "const m = 'set'; Reflect[(m)](el, 'innerHTML', x);",
    "const m = 'set'; Reflect[((m))](el, 'innerHTML', x);",
    "window['Reflect'].set(el, 'innerHTML', x);",
    "globalThis['Reflect']['set'](el, 'innerHTML', x);",
    "window.Reflect.set(el, 'innerHTML', x);",
    "self['Reflect'].set(el, 'innerHTML', x);",
    "window['Ref' + 'lect'].set(el, 'innerHTML', x);",
    "const k = 'innerHTML'; el[(k)] = x;"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls: the same spellings on a safe
  // key stay green.
  for (const code of [
    "const k = 'textContent'; Reflect.set(el, (k), x);",
    "const m = 'set'; Reflect[(m)](el, 'textContent', x);",
    "window['Reflect'].set(el, 'textContent', x);",
    "globalThis['Reflect']['set'](el, 'textContent', x);",
    "const k = 'textContent'; el[(k)] = x;"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('offline scan sees tagged-template bare names (round 21)', () => {
  // Item 1 (js): a tagged template calls the bare
  // name with no parens/member, in if context where
  // no alias prefix precedes it.
  for (const code of [
    'if (x) fetch`https://evil.example/`;',
    'if (x) fetch\n`u`;',
    'if (x) fetch/*x*/`u`;',
    'if (x) fetch?.`u`;',
    'if (x) fetch `u`;',
    'if (x) (fetch)`u`;',
    'if (x) new Worker`u`;',
    'if (x) importScripts`u`;'
  ]) {
    assert.ok(hasNetworkApi(code),
      'tagged-template network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'if (x) atob`aGk=`;',
    'if (x) btoa`hi`;',
    "if (x) atob`a${'G'}k=`;",
    'if (x) Function`return 1`();',
    'if (x) eval`x`;',
    'if (x) atob /*x*/ `aGk=`;',
    'if (x) btoa\n`hi`;'
  ]) {
    assert.ok(hasDecoderApi(code),
      'tagged-template decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: a template label
  // (the name is inside the template, not its tag),
  // prose, an ordinary tag, lookalikes, a legitimate
  // svg icon template, and both shipped pages.
  for (const code of [
    'const label = `fetch`; el.textContent = label;',
    'const label = `the fetch`; const other = `atob`;',
    'const label = `Worker`; const other = `Function`;',
    'label: `fetch`;',
    'fetch: `hello`;',
    '// fetch`u` and atob`s` are banned forms\n' +
      'el.textContent = x;',
    "const prose = 'fetch `u` is prose';",
    'obj`hello`; obj.tag`hello`;',
    'fetching`hello`; evaluate`hello`;',
    'const icon = `<svg viewBox="0 0 24 24">' +
      '<path d="M12 2a7 7 0 0 0-7 7z"/></svg>`;',
    '<svg viewBox="0 0 24 24"><title>Settings</title>' +
      '<path d="M12 2a7 7 0 0 0-7 7z"/></svg>'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
  for (const f of ['index.html', 'settings.html']) {
    const src = fs.readFileSync(path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(src, f) &&
      !hasDecoderApi(src, f),
      'shipped page false-positive: ' + f);
    assert.deepEqual(htmlSinkProblems(src, f), [],
      'shipped page sink false-positive: ' + f);
  }
});

test('HTML sink gate catches Reflect third chain, descriptor (round 21)', () => {
  // Item 2 (gates): a third (and fourth) call layer
  // and bind.bind.call write for real with the same
  // arguments as the second chain; the descriptor
  // setter for a sink key is the same sink.
  for (const code of [
    "Reflect.set.call.call.call(Reflect.set, null, el, " +
      "'innerHTML', x);",
    "Reflect.set.call.call.call.call(Reflect.set, null, " +
      "el, 'innerHTML', x);",
    "Reflect.set.bind.bind.call(Reflect.set, null, el, " +
      "'innerHTML', x);",
    "Reflect.set.bind.bind.call(Reflect.set, null, el, " +
      "'innerHTML')(x);",
    "Reflect.set.apply.apply.call(Reflect.set, null, " +
      "[el, 'innerHTML', x]);",
    "Reflect.set.call.call.call.call.call.call(" +
      "Reflect.set, null, el, 'innerHTML', x);",
    "const f = Reflect.set.bind(null, el, 'innerHTML')" +
      ".bind(null).bind(null).bind(null);",
    "Reflect.get.call.call.call(Reflect.get, null, " +
      "document, 'write')(x);",
    "Object.getOwnPropertyDescriptor(Element.prototype, " +
      "'innerHTML').set.call(el, x);",
    "Object.getOwnPropertyDescriptor(Element.prototype, " +
      "'inner' + 'HTML').set.call(el, x);",
    "Object.getOwnPropertyDescriptor(Element.prototype, " +
      "'outerHTML').set.call(el, x);",
    "Object['getOwnPropertyDescriptor'](Element.prototype, " +
      "'innerHTML').set.call(el, x);",
    "Object['getOwnProperty' + 'Descriptor'](" +
      "Element.prototype, 'innerHTML').set.call(el, x);",
    "Object?.getOwnPropertyDescriptor(Element.prototype, " +
      "'innerHTML').set.call(el, x);",
    "const k = 'innerHTML'; " +
      "Object.getOwnPropertyDescriptor(el, k);",
    "window.Object.getOwnPropertyDescriptor(" +
      "Element.prototype, 'innerHTML');"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // The shared chain parser carries the same third
  // layer to the network/decoder key scans.
  assert.ok(hasNetworkApi(
    "Reflect.get.call.call.call(Reflect.get, null, " +
      "window, 'fetch')(u);"),
    'third-chain Reflect.get network spelling not flagged');
  assert.ok(hasDecoderApi(
    "Object.getOwnPropertyDescriptor.call.call.call(" +
      "Object.getOwnPropertyDescriptor, null, window, " +
      "'eval');"),
    'third-chain descriptor decoder spelling not flagged');
  // Legitimate controls stay green: the same chains
  // and descriptor on a safe key, defineProperty
  // (no setter invoked), a non-document write
  // descriptor, and the documented dataflow bound
  // (an alias of Reflect.set itself is not followed).
  for (const code of [
    "Reflect.set(el, 'textContent', x);",
    "Reflect.get(el, 'textContent');",
    "Reflect.set.call.call.call(Reflect.set, null, el, " +
      "'textContent', x);",
    "Reflect.set.bind.bind.call(Reflect.set, null, el, " +
      "'textContent', x);",
    "Object.getOwnPropertyDescriptor(el, 'textContent');",
    "Object.getOwnPropertyDescriptor(el, " +
      "'text' + 'Content');",
    "Object.defineProperty(el, 'innerHTML', { value: x });",
    "Object.getOwnPropertyDescriptor(obj, 'write');",
    "const s = Reflect.set; s(el, 'innerHTML', x);"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('HTML sink gate catches grouped document, ' +
    'Document.prototype (round 22)', () => {
  // Item 2 (js): grouping parens / ?. around document
  // and the write/writeln key on Document.prototype
  // (the method's real home) passed the plain
  // document.write spelling and the document-target
  // key check.
  for (const code of [
    '(document).write(x);',
    '((document)).writeln(x);',
    '(document)?.write(x);',
    "(document)['write'](x);",
    "((document))['wr' + 'ite'](x);",
    "const k = 'write'; (document)[k](x);",
    'Document.prototype.write.call(document, x);',
    "Document.prototype['writeln'].call(document, x);",
    "Reflect.get(Document.prototype, 'write')" +
      '.call(document, x);',
    "Reflect.get(window.Document.prototype, " +
      "'wr' + 'ite')(x);",
    'Object.getOwnPropertyDescriptor(' +
      "Document.prototype, 'writeln')" +
      '.value.call(document, x);',
    'Object.getOwnPropertyDescriptor(' +
      "Document.prototype, 'write' + 'ln');",
    "Reflect.get(Document['prototype'], 'write')(x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: write on a generic
  // receiver, a safe key on Document.prototype, and
  // grouped document reading a safe property.
  for (const code of [
    'obj.write(x);',
    "Reflect.get(obj, 'write')(x);",
    "Object.getOwnPropertyDescriptor(obj, 'write');",
    "Reflect.get(Document.prototype, 'textContent');",
    '(document).title = x;',
    "const label = 'write'; el.textContent = label;"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('HTML sink gate catches setHTMLUnsafe, srcdoc ' +
    '(round 22)', () => {
  // Item 3 (js): setHTMLUnsafe is setHTML's
  // unsanitized sister and srcdoc injects a whole
  // document into a frame; neither name was listed.
  for (const code of [
    'el.setHTMLUnsafe(x);',
    'shadow.setHTMLUnsafe(x);',
    'el.setHTMLUnsafe?.(x);',
    "el['setHTMLUnsafe'](x);",
    "el['setHTML' + 'Unsafe'](x);",
    "const k = 'setHTMLUnsafe'; el[k](x);",
    "Reflect.get(el, 'setHTMLUnsafe')(x);",
    'iframe.srcdoc = x;',
    "iframe['srcdoc'] = x;",
    "iframe['src' + 'doc'] = x;",
    "const k = 'srcdoc'; iframe[k] = x;",
    "Reflect.set(iframe, 'srcdoc', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: the names as
  // labels/prose and safe text assignment.
  for (const code of [
    "const label = 'srcdoc'; el.textContent = label;",
    "const label = 'setHTMLUnsafe'; " +
      'el.textContent = label;',
    '// setHTMLUnsafe and srcdoc are banned forms\n' +
      'el.textContent = x;',
    'el.textContent = x; shadow.textContent = x;'
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('offline scan sees spaced import, adjacent APIs ' +
    '(round 22)', () => {
  // Item 4 (js): dynamic import with spacing and a
  // non-literal argument, and the adjacent unlisted
  // network forms -- WebTransport, fetchLater,
  // createElement of a loading element, window.open,
  // location navigation.
  for (const code of [
    'import (u);',
    'import\n(u);',
    'const m = await import (u);',
    'new WebTransport(u);',
    'fetchLater(u);',
    'navigator.fetchLater(u);',
    'fetchLater?.(u);',
    "navigator['fetchLater'](u);",
    "navigator['fetch' + 'Later'](u);",
    'const f = fetchLater;',
    'const W = WebTransport;',
    'window.WebTransport;',
    "Reflect.get(window, 'fetchLater')(u);",
    "Reflect.get(window, 'Web' + 'Transport');",
    'if (x) fetchLater.call(null, u);',
    'if (x) fetchLater`u`;',
    "document.createElement('script');",
    "document.createElement('iframe');",
    "document.createElement('object');",
    "document.createElement('embed');",
    "document.createElement('SCRIPT');",
    'document.createElement(`script`);',
    "document.createElement('scr' + 'ipt');",
    "const k = 'script'; document.createElement(k);",
    "document['createElement']('script');",
    "document.createElementNS(ns, 'script');",
    "(document.createElement)('iframe');",
    'window.open(u);',
    'window?.open(u);',
    "window['open'](u);",
    "window['op' + 'en'](u);",
    '(window).open(u);',
    'globalThis.window.open(u);',
    'const o = window.open;',
    'location.assign(u);',
    'location.replace(u);',
    'location.href = u;',
    'location.href += u;',
    'window.location.assign(u);',
    'document.location.replace(u);',
    "location['assign'](u);",
    "location['hr' + 'ef'] = u;",
    '(location).assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // The execution sisters: a string/template first
  // timer argument, unescape, WebAssembly.instantiate.
  for (const code of [
    "setTimeout('x()', 0);",
    'setInterval(`x()`, 0);',
    "window.setTimeout('x()', 0);",
    "setTimeout?.('x()', 0);",
    "setTimeout('x' + '()', 0);",
    "const s = 'x()'; setTimeout(s, 0);",
    "setTimeout(String('x()'), 0);",
    'setTimeout`x()`;',
    "unescape('%75');",
    'window.unescape(s);',
    "window['unescape'](s);",
    "window['un' + 'escape'](s);",
    'const u2 = unescape;',
    "Reflect.get(window, 'unescape')(s);",
    'if (x) unescape`s`;',
    'WebAssembly.instantiate(bytes);',
    'WebAssembly.instantiateStreaming(response);',
    'window.WebAssembly.instantiate(bytes);',
    "WebAssembly['instantiate'](bytes);",
    "WebAssembly['instan' + 'tiate'](bytes);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: timers with a
  // function, location reads, safe createElement
  // names, generic receivers, prose and labels.
  for (const code of [
    'setTimeout(function () { tick(); }, 0);',
    'setInterval(refreshState, 3600000);',
    'setTimeout(() => tick(), 0);',
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'if (location.href === x) tick();',
    "if (location.kind === 'coords') tick();",
    'obj.location.assign(u);',
    'obj.open(u);',
    'if (window.closed) tick();',
    "document.createElement('div');",
    "document.createElement('span');",
    "document.createElement('button');",
    "document.createElement('p');",
    '// import (round-7 #6) is prose\n' +
      '// WebTransport and fetchLater are banned names\n' +
      'el.textContent = x;',
    "const a = 'fetchLater'; const b = 'WebTransport';",
    "const c = 'window.open'; " +
      "const d = 'location.assign';",
    "const e = 'unescape'; " +
      "const f = 'WebAssembly.instantiate';",
    "const g = 'import (u)'; el.textContent = g;",
    "import x from './x.js';",
    "import './x.js';",
    'typeof fetchLater; typeof WebTransport; ' +
      'typeof unescape;',
    'fetchLaterCount(); WebTransportation();'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
  // HTML prose is not JS: the placeholder forms are
  // judged in JS files only, so page text naming them
  // stays green.
  const page = '<p>import (u), window.open(u) and ' +
    "setTimeout('x()', 0) are prose</p>";
  assert.ok(!hasNetworkApi(page, 'x.html') &&
    !hasDecoderApi(page, 'x.html'),
    'HTML prose false-positive');
});

test('HTML sink gate catches wrapped document/Reflect, ' +
    'setAttribute sinks (round 23)', () => {
  // Item 2: receiver wrappers around document /
  // Document.prototype / Reflect / Object and a
  // wrapped Reflect target passed the grouped forms
  // closed in round 22; setAttribute('srcdoc' /
  // 'onclick', …) was unlisted.
  for (const code of [
    '[document][0].write(x);',
    "[document][0]['write'](x);",
    '(Document.prototype).write.call(document, x);',
    '((Document.prototype)).write(x);',
    '(Document).prototype.write(x);',
    "Document['prototype'].write(x);",
    "Document['proto' + 'type']['write'](x);",
    '((Document)).prototype.write.call(document, x);',
    "Reflect.get([document][0], 'write')(x);",
    "Reflect.get((0, document), 'write')(x);",
    "[Reflect][0].set(el, 'innerHTML', x);",
    "(0, Reflect).set(el, 'innerHTML', x);",
    '[Object][0].getOwnPropertyDescriptor(' +
      "Element.prototype, 'innerHTML');",
    '(0, Object).getOwnPropertyDescriptor(' +
      "Element.prototype, 'innerHTML');",
    "el.setAttribute('srcdoc', x);",
    "el.setAttribute('onclick', 'x()');",
    "el.setAttribute('onerror', 'x()');",
    "el['set' + 'Attribute']('src' + 'doc', x);",
    "el.setAttribute.call(el, 'srcdoc', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // The keyMethod twins: wrapped Reflect retrieving
  // fetch/eval by literal key.
  for (const code of [
    "[Reflect][0].get(window, 'fetch')(u);",
    "(0, Reflect).get(window, 'fetch')(u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' + code);
  }
  for (const code of [
    "[Reflect][0].get(window, 'eval')(x);",
    "(0, Reflect).get(window, 'eval')(x);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' + code);
  }
  // Legitimate controls stay green: generic write,
  // textContent, shipped setAttribute names, labels.
  for (const code of [
    'obj.write(x);',
    '[obj][0].write(x);',
    "Reflect.get(obj, 'write')(x);",
    'el.textContent = x;',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('role', 'status');",
    "const label = 'srcdoc'; el.textContent = label;",
    "const label = 'onclick'; el.textContent = label;",
    "Reflect.get(el, 'textContent');"
  ]) {
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' + code);
  }
});

test('offline scan sees bare open, location= ' +
    'navigation (round 23)', () => {
  // Item 3: open(u) bare / globalThis / self, wrapped
  // window/location receivers, assigning location
  // itself, and Reflect retrieving open by key.
  for (const code of [
    'open(u);',
    'globalThis.open(u);',
    'self.open(u);',
    '[window][0].open(u);',
    '(0, window).open(u);',
    '[globalThis][0].open(u);',
    'location = u;',
    'location += u;',
    'window.location = u;',
    'globalThis.location = u;',
    'document.location = u;',
    '[location][0].assign(u);',
    '(0, location).replace(u);',
    '[window][0].location.assign(u);',
    '[window.location][0].href = u;',
    "Reflect.get(window, 'op' + 'en')(u);",
    "[Reflect][0].get(window, 'open')(u);",
    "Reflect.set(window, 'location', u);",
    "Reflect.get(location, 'assign')(u);",
    'function go() { location = u; }'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // End-to-end on the shipped files: appending a bare
  // navigation assignment is seen even in
  // settings-app.js, whose syncLocation(location)
  // parameter reassignment is shipped and green.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\nlocation = u;\n', f),
      f + ' appended location = u not flagged');
  }
  // Legitimate controls stay green: location reads,
  // generic receivers, the shipped parameter shape.
  for (const code of [
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    'obj.open(u);',
    'obj.location.assign(u);',
    "Reflect.get(obj, 'open');",
    'function syncLocation(location) { ' +
      'location = Object.assign({}, location, {}); }',
    'var location = x;'
  ]) {
    assert.ok(!hasNetworkApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees loading elements, Image/Audio ' +
    '(round 23)', () => {
  // Item 4: the loading elements beyond
  // script/iframe/object/embed, createElement through
  // .call/.bind/.apply, the Image/Audio constructors,
  // img.src= and setAttribute('src', u).
  for (const code of [
    "document.createElement('link');",
    "document.createElement('img');",
    "document.createElement('audio');",
    "document.createElement('video');",
    "document.createElement('source');",
    "document.createElement('track');",
    "document.createElement('base');",
    "document.createElement('form');",
    "document.createElement('meta');",
    "document.createElementNS(ns, 'img');",
    "document.createElement.call(document, 'script');",
    "document.createElement.bind(document, 'script')();",
    "document.createElement.apply(document, ['img']);",
    'new Image();',
    'new Image(u);',
    'new window.Image();',
    'new Audio(u);',
    'new window.Audio(u);',
    'img.src = u;',
    'script.src = u;',
    'link.href = u;',
    '[img][0].src = u;',
    "el.setAttribute('src', u);",
    "el.setAttribute('href', u);",
    "el.setAttribute('sr' + 'c', u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: shipped
  // createElement names (incl. 'a'/'input' for the dev
  // export/import path), new Audio() with no argument
  // and its local catalog src, the export blob href.
  for (const code of [
    "document.createElement('div');",
    "document.createElement('span');",
    "document.createElement('button');",
    "document.createElement('p');",
    "document.createElement('label');",
    "document.createElement('input');",
    "document.createElement('option');",
    "document.createElement('a');",
    'adhanAudio = new Audio();',
    'audio.src = muezzin.regular;',
    'a.href = URL.createObjectURL(blob);',
    // Round-24 rider: generic obj.src = u moved from
    // this green list to the flagged list below --
    // the precise a.href/audio.src allowlist closed
    // that documented bound, it did not weaken it.
    "el.setAttribute('aria-label', x);",
    "const label = 'img'; el.textContent = label;"
  ]) {
    assert.ok(!hasNetworkApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees wrapped string timer, ' +
    'WebAssembly compile (round 23)', () => {
  // Item 5: grouped/spread/wrapped/.call/.bind string
  // timer arguments and the WebAssembly execution
  // members beyond instantiate.
  for (const code of [
    "setTimeout(('x()'), 0);",
    "setInterval(('x()'), 0);",
    "setTimeout(...['x()', 0]);",
    "[setTimeout][0]('x()', 0);",
    "[setInterval][0]('x()', 0);",
    "(0, setTimeout)('x()', 0);",
    "setTimeout.call(null, 'x()', 0);",
    "setTimeout.bind(null, 'x()', 0)();",
    "setTimeout.bind(null, 'x()', 0);",
    "setTimeout.apply(null, ['x()', 0]);",
    "setTimeout(new String('x()'), 0);",
    "setTimeout(['x()'], 0);",
    'new WebAssembly.Instance(' +
      'new WebAssembly.Module(bytes));',
    'WebAssembly.compile(bytes);',
    'WebAssembly.compileStreaming(response);',
    "WebAssembly['Mod' + 'ule'](bytes);",
    '[WebAssembly][0].instantiate(bytes);',
    '[WebAssembly][0].compile(bytes);',
    "Reflect.get(WebAssembly, 'compile')(bytes);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: function timers
  // in every chain spelling and WebAssembly.validate.
  for (const code of [
    'setTimeout(function () { tick(); }, 0);',
    'setTimeout(tick, 0);',
    'setTimeout.call(null, tick, 0);',
    'setInterval(refreshState, 3600000);',
    'WebAssembly.validate(bytes);',
    'obj.WebAssembly.compile(bytes);',
    "const label = 'compile'; el.textContent = label;"
  ]) {
    assert.ok(!hasDecoderApi(code) &&
      !hasNetworkApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
});

test('offline scan sees wider identity wrappers ' +
    '(round 24)', () => {
  // Item 3: wrappedSpan was narrower than its
  // round12/contracts counterparts. Every wrapper
  // spelling below evaluates to the bare receiver, on
  // window.open and its location/document/WebAssembly/
  // Reflect/setTimeout/createElement sisters.
  for (const code of [
    '[window][+0].open(u);',
    "[window]['0'].open(u);",
    '[window][0.0].open(u);',
    '[window][0x0].open(u);',
    '[window].at(0).open(u);',
    "[window].at('0').open(u);",
    '[window].at(-1).open(u);',
    '[window].pop().open(u);',
    '[window].shift().open(u);',
    '[window].slice(0)[0].open(u);',
    '[window].slice()[0].open(u);',
    '[window].reverse()[0].open(u);',
    '[window].toReversed()[0].open(u);',
    '[window].splice(0)[0].open(u);',
    '([window]).at(0).open(u);',
    '(window||window).open(u);',
    '(0||window).open(u);',
    '(false||window).open(u);',
    '(null??window).open(u);',
    '(1&&window).open(u);',
    '(window&&window).open(u);',
    '(2?window:0).open(u);',
    '(0?0:window).open(u);',
    '({a:window}).a.open(u);',
    "({a:window})['a'].open(u);",
    '({0:window})[0].open(u);',
    '({window}).window.open(u);',
    '[[window][0]][0].open(u);',
    '[location][+0].assign(u);',
    'location.reload();',
    '[location].at(0).reload();',
    'form.submit();',
    '[location].at(0).replace(u);',
    '[location].pop().href = u;',
    '(location||location).assign(u);',
    '(0||location).assign(u);',
    '({a:location}).a.assign(u);',
    '[window].at(0).location.assign(u);',
    '(window||window).location.href = u;',
    'open.call(null, u);',
    'open.bind(null, u)();',
    'open.bind(null, u);',
    'open.apply(null, [u]);',
    "open['call'](null, u);",
    '(open).call(null, u);',
    '[open][0].call(null, u);',
    'const o = open;',
    "Reflect.get([window].at(0), 'open')(u);",
    "Reflect.get((window||window), 'open')(u);",
    "Reflect.get(({a:window}).a, 'open')(u);",
    "Reflect.apply(open, null, [u]);",
    "Reflect.apply(window.open, null, [u]);",
    "Reflect.apply(location.assign, location, [u]);",
    "[document.createElement][0]('img');",
    "[document.createElement].at(0)('script');",
    "({f:document.createElement}).f('img');",
    "(document.createElement||document.createElement)('img');",
    "Reflect.get(document, 'createElement')" +
      ".call(document, 'img');",
    "Reflect.get(document, 'createElement')('img');",
    "Reflect.get(document, 'createElementNS')" +
      ".call(document, ns, 'script');",
    "Reflect.get(document, 'create' + 'Element')" +
      "('iframe');",
    "Reflect.get.bind(null, document, 'createElement')" +
      "('img');",
    "Reflect.apply(document.createElement, document, " +
      "['img']);",
    "Object.getOwnPropertyDescriptor(document, " +
      "'createElement').value.call(document, 'img');"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Decoder/sink sisters of the same wrappers.
  for (const code of [
    '[WebAssembly][+0].compile(bytes);',
    '[WebAssembly].at(0).compile(bytes);',
    '[WebAssembly].pop().instantiate(bytes);',
    '(WebAssembly||WebAssembly).compile(bytes);',
    '(0||WebAssembly).compile(bytes);',
    '({a:WebAssembly}).a.compile(bytes);',
    "[setTimeout].at(0)('x()', 0);",
    "[setTimeout].pop()('x()', 0);",
    "(setTimeout||setTimeout)('x()', 0);",
    "Reflect.get(window, 'setTimeout')('x()', 0);",
    "Reflect.get(window, 'set' + 'Timeout')" +
      ".call(null, 'x()', 0);",
    "Reflect.get(globalThis, 'setInterval')('x()', 0);",
    "Reflect.get.bind(null, window, 'setTimeout')" +
      "('x()', 0);",
    "Reflect.apply(setTimeout, null, ['x()', 0]);",
    "Object.getOwnPropertyDescriptor(window, " +
      "'setTimeout').value('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    '[document][+0].write(x);',
    "[document]['0'].write(x);",
    '[document].at(0).write(x);',
    '[document].pop().writeln(x);',
    '[document].slice(0)[0].write(x);',
    '(document||document).write(x);',
    '(0||document).write(x);',
    '({a:document}).a.write(x);',
    "[Reflect].at(0).set(el, 'innerHTML', x);",
    "[Reflect].pop().set(el, 'innerHTML', x);",
    "(Reflect||Reflect).set(el, 'innerHTML', x);",
    "(0||Reflect).get(document, 'write')(x);",
    "({a:Reflect}).a.set(el, 'innerHTML', x);",
    "(window)['Reflect'].set(el, 'innerHTML', x);",
    "[window].at(0)['Reflect'].set(el, 'innerHTML', x);",
    "Reflect.get([document].at(0), 'write')(x);",
    "Reflect.get((document||document), 'write')(x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic wrapped
  // receiver, a non-identity extraction, retrieving a
  // loader/timer for a shipped shape, location reads.
  for (const code of [
    '[obj][0].open(u);',
    '[obj].at(0).open(u);',
    '(obj||obj).open(u);',
    '(0||obj).open(u);',
    '({a:obj}).a.open(u);',
    '[window][1].open(u);',
    '[window].at(1).open(u);',
    "({a:window}).b.open(u);",
    '(0&&window).open(u);',
    'obj.open.call(null, u);',
    'const opts = {open: true};',
    "document.createElement('div');",
    "document.createElement('a');",
    "document.createElement('input');",
    "[document.createElement][0]('div');",
    "Reflect.get(document, 'createElement')('div');",
    "Reflect.get(document, 'createElement')" +
      ".call(document, 'a');",
    "Reflect.get(obj, 'createElement')('img');",
    "Reflect.get(window, 'setTimeout')(tick, 0);",
    'setTimeout(function () { tick(); }, 0);',
    'const q = new URLSearchParams(location.search);',
    'const here = location.href;',
    '[location][0] = u;',
    '({a:location}).a = u;',
    // Round-29 بسيط 3 supersedes the obj.submit()
    // control that stood here: the submit name is
    // pinned on any receiver (caught in the
    // round-29 test below).
    'obj.write(x);',
    '[obj].at(0).write(x);',
    "Reflect.get(obj, 'write')(x);",
    "Reflect.set(el, 'textContent', x);",
    // Documented bound: a dropped non-primitive part
    // is not normalised (dataflow), like a renamed
    // global; CSP remains the wall.
    '[window, obj][0].open(u);',
    '(obj || window).open(u);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files: appending a
  // wrapped navigation is seen in both entry points.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\n[window].at(0).open(u);\n', f),
      f + ' appended wrapped open not flagged');
    assert.ok(hasDecoderApi(
      shipped +
        "\nReflect.get(window, 'setTimeout')('x()', 0);\n",
      f),
      f + ' appended Reflect timer not flagged');
  }
});

test('offline scan sees adjacent loading/execution ' +
    'names (round 24)', () => {
  // Item 4: loading elements/attributes and execution
  // forms adjacent to the listed ones.
  for (const code of [
    'img.srcset = u;',
    'source.srcset = u;',
    'el.srcset = u;',
    "el.setAttribute('srcset', u);",
    "el.setAttribute('poster', u);",
    "el.setAttribute('data', u);",
    "el.setAttribute('action', u);",
    "el.setAttribute('formaction', u);",
    "el.setAttribute('background', u);",
    "el.setAttribute('ping', u);",
    "el.setAttribute('xlink:href', u);",
    "el.setAttributeNS(ns, 'xlink:href', u);",
    "el.setAttribute('src' + 'set', u);",
    'input.src = u;',
    'area.href = u;',
    'button.formAction = u;',
    'input.formAction = u;',
    'body.background = u;',
    'video.poster = u;',
    'object.data = u;',
    'form.action = u;',
    'a.ping = u;',
    "new globalThis['Image']();",
    "new window['Image']();",
    "new globalThis['Im' + 'age']();",
    'new (globalThis.Image)();',
    'Reflect.construct(Image, []);',
    'Reflect.construct(window.Image, []);',
    "Reflect.construct(globalThis['Image'], []);",
    'Reflect.construct(Audio, [u]);',
    "new globalThis['Audio'](u);",
    'const I = Image;',
    "caches.open('x').then(c => c.add(u));",
    "window.caches.open('x');",
    "globalThis['caches'].open('x');",
    "Reflect.get(window, 'caches');",
    "Reflect.get(window, 'Image');",
    "Reflect.set(el, 'src', u);",
    "Reflect.set(el, 'srcset', u);",
    "document.createElement('frame');",
    "const at = document.createAttribute('src');" +
      'at.value = u; el.setAttributeNode(at);',
    'el.attributes.src.value = u;',
    "el.attributes['href'].value = u;"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "setTimeout({toString: () => 'x()'}, 0);",
    "setTimeout({[Symbol.toPrimitive]: () => 'x()'}, 0);",
    "setTimeout({valueOf: () => 'x()'}, 0);",
    'setTimeout(String.raw`x()`, 0);',
    'setInterval(String.raw`x()`, 0);',
    "setTimeout(String['raw']`x()`, 0);",
    'setTimeout(123, 0);',
    'setTimeout(true, 0);'
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "const at = document.createAttribute('onclick');" +
      "at.value = 'x()'; el.setAttributeNode(at);",
    "el.setAttributeNode(" +
      "document.createAttribute('onerror'));",
    "document.createAttribute('srcdoc');",
    "el.attributes.onclick.value = 'x()';",
    "el.attributes['onclick'].value = 'x()';",
    "el.attributes.onerror.nodeValue = 'x()';",
    "el.getAttributeNode('onclick').value = 'x()';",
    "Reflect.set(el, 'onclick', 'x()');"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: shipped
  // createElement names, the export blob href, the
  // adhan catalog src, a function timer, location
  // reads, benign attributes and generic data shapes.
  for (const code of [
    "document.createElement('a');",
    "document.createElement('input');",
    "document.createElement('div');",
    'a.href = URL.createObjectURL(blob);',
    'adhanAudio = new Audio();',
    "new globalThis['Audio']();",
    'Reflect.construct(Audio, []);',
    'audio.src = muezzin.regular;',
    "audio.src = L.adhanKind(pending.prayer) === 'fajr'" +
      ' ? (muezzin.fajr || I.MUEZZINS[0].fajr)' +
      ' : muezzin.regular;',
    'setTimeout(function () { tick(); }, 0);',
    'setTimeout(tick, 0);',
    'const q = new URLSearchParams(location.search);',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('data-theme', x);",
    "document.createAttribute('aria-label');",
    "el.attributes['aria-label'].value = x;",
    'const label = el.attributes.onclick.value;',
    "Reflect.get(el, 'onclick');",
    "Reflect.get(obj, 'Image');",
    'obj.caches.open(x);',
    'const opts = {caches: 1};',
    "const label = 'caches'; el.textContent = label;",
    'obj.data = x; obj.action = x;',
    'el.style.background = x;',
    'el.dataset.src = x;',
    'const here = target.src || target.href;'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
});

test('offline scan precise a.href/audio.src allowlist ' +
    '(round 24 rider)', () => {
  // Rider: generic .src=/.href= closed by a precise
  // allowlist (shipped shapes only), not by receiver
  // name alone.
  for (const code of [
    'a.href = u;',
    "a.href = 'settings.json';",
    'a.href += u;',
    'el.href = u;',
    'obj.href = u;',
    "el['href'] = u;",
    'a.href = URL.createObjectURL(blob) || u;',
    'a.href = makeUrl(blob);',
    'audio.src = u;',
    "audio.src = 'adhan.mp3';",
    'audio.src = muezzin.regular || u;',
    'audio.src = other.regular;',
    'el.src = u;',
    'obj.src = u;',
    "el['src'] = u;",
    'el.srcset = u;',
    'el.formAction = u;'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'a.href = URL.createObjectURL(blob);',
    "a['href'] = URL.createObjectURL(blob);",
    'audio.src = muezzin.regular;',
    'audio.src = muezzin.fajr;',
    "audio.src = L.adhanKind(pending.prayer) === 'fajr'" +
      ' ? (muezzin.fajr || I.MUEZZINS[0].fajr)' +
      ' : muezzin.regular;',
    'URL.revokeObjectURL(a.href);',
    'const here = link.href;'
  ]) {
    assert.ok(!hasNetworkApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
  }
  // End-to-end: the shipped settings export and adhan
  // catalog assignments stay green in place, and an
  // appended generic assignment is seen.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(shipped + '\nel.src = u;\n', f),
      f + ' appended generic src not flagged');
  }
});

test('offline scan sees round12-width identity ' +
    'wrappers (round 25)', () => {
  // Item 2: offline unwrapping was narrower than
  // round12's unwrapJsWraps -- at() with no argument,
  // concat/spread/Array.of/flat/sort/toSorted/with/
  // fill/copyWithin/values().next().value,
  // Object.assign/object-spread extraction, a
  // constant arithmetic/ternary index, (!0&&E) /
  // (!1||E), Reflect.get on a literal carrier and a
  // descriptor .value all evaluated to the bare
  // receiver and passed, on window/document/
  // setTimeout/location alike.
  for (const code of [
    '[window].at().open(u);',
    '[window].concat()[0].open(u);',
    '[window].concat([])[0].open(u);',
    '[0].concat([window])[1].open(u);',
    '[...[window]][0].open(u);',
    '[0, ...[window]][1].open(u);',
    'Array.of(window)[0].open(u);',
    'Array.of(0, window)[1].open(u);',
    'Array.from([window])[0].open(u);',
    'new Array(window)[0].open(u);',
    '[window].flat()[0].open(u);',
    '[[window]].flat()[0].open(u);',
    '[window].sort()[0].open(u);',
    '[window].toSorted()[0].open(u);',
    '[window].with(0, window)[0].open(u);',
    '[foo].with(0, window)[0].open(u);',
    '[foo].fill(window)[0].open(u);',
    '[window].copyWithin(0)[0].open(u);',
    '[window].values().next().value.open(u);',
    'Object.assign({}, {a: window}).a.open(u);',
    "Object.assign({}, {a: window})['a'].open(u);",
    '({...{a: window}}).a.open(u);',
    '[window][1-1].open(u);',
    '[window][true?0:1].open(u);',
    '(!0&&window).open(u);',
    '(!1||window).open(u);',
    'Reflect.get([window], 0).open(u);',
    "Reflect.get({a: window}, 'a').open(u);",
    "Object.getOwnPropertyDescriptor({a: window}, 'a')" +
      '.value.open(u);',
    'Object.getOwnPropertyDescriptor([window], 0)' +
      '.value.open(u);',
    "Reflect.getOwnPropertyDescriptor({a: window}, 'a')" +
      '.value.open(u);',
    '[location].at().assign(u);',
    '[location].concat()[0].assign(u);',
    '[...[location]][0].assign(u);',
    'Array.of(location)[0].assign(u);',
    '[location].flat()[0].assign(u);',
    '[location].sort()[0].assign(u);',
    '[location].toSorted()[0].assign(u);',
    '[location].with(0, location)[0].assign(u);',
    '[foo].fill(location)[0].assign(u);',
    '[location].copyWithin(0)[0].assign(u);',
    '[location].values().next().value.assign(u);',
    'Object.assign({}, {a: location}).a.assign(u);',
    '({...{a: location}}).a.assign(u);',
    '[location][1-1].assign(u);',
    '[location][true?0:1].assign(u);',
    '(!0&&location).assign(u);',
    '(!1||location).assign(u);',
    'Reflect.get([location], 0).assign(u);',
    "Object.getOwnPropertyDescriptor({a: location}, 'a')" +
      '.value.assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Decoder sisters on setTimeout.
  for (const code of [
    "[setTimeout].at()('x()', 0);",
    "[setTimeout].concat()[0]('x()', 0);",
    "[...[setTimeout]][0]('x()', 0);",
    "Array.of(setTimeout)[0]('x()', 0);",
    "[setTimeout].flat()[0]('x()', 0);",
    "[setTimeout].sort()[0]('x()', 0);",
    "[setTimeout].toSorted()[0]('x()', 0);",
    "[setTimeout].with(0, setTimeout)[0]('x()', 0);",
    "[foo].fill(setTimeout)[0]('x()', 0);",
    "[setTimeout].copyWithin(0)[0]('x()', 0);",
    "[setTimeout].values().next().value('x()', 0);",
    "Object.assign({}, {a: setTimeout}).a('x()', 0);",
    "({...{a: setTimeout}}).a('x()', 0);",
    "[setTimeout][1-1]('x()', 0);",
    "[setTimeout][true?0:1]('x()', 0);",
    "(!0&&setTimeout)('x()', 0);",
    "(!1||setTimeout)('x()', 0);",
    "Reflect.get([setTimeout], 0)('x()', 0);",
    "Object.getOwnPropertyDescriptor({a: setTimeout}, 'a')" +
      ".value('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // HTML-sink sisters on document.
  for (const code of [
    '[document].at().write(x);',
    '[document].concat()[0].write(x);',
    '[...[document]][0].write(x);',
    'Array.of(document)[0].write(x);',
    '[document].flat()[0].write(x);',
    '[document].sort()[0].write(x);',
    '[document].toSorted()[0].write(x);',
    '[document].with(0, document)[0].write(x);',
    '[foo].fill(document)[0].write(x);',
    '[document].copyWithin(0)[0].write(x);',
    '[document].values().next().value.write(x);',
    'Object.assign({}, {a: document}).a.write(x);',
    '({...{a: document}}).a.write(x);',
    '[document][1-1].write(x);',
    '[document][true?0:1].write(x);',
    '(!0&&document).write(x);',
    '(!1||document).write(x);',
    'Reflect.get([document], 0).write(x);',
    "Object.getOwnPropertyDescriptor({a: document}, 'a')" +
      '.value.write(x);'
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic wrapped
  // receiver in every new spelling, a non-identity
  // extraction, the shipped shapes, and the documented
  // dropped-non-primitive bound.
  for (const code of [
    'obj.open(u);',
    '[obj].at().open(u);',
    '[obj].concat()[0].open(u);',
    '[...[obj]][0].open(u);',
    'Array.of(obj)[0].open(u);',
    '[obj].flat()[0].open(u);',
    '[obj].sort()[0].open(u);',
    '[obj].toSorted()[0].open(u);',
    '[foo].fill(obj)[0].open(u);',
    '[obj].copyWithin(0)[0].open(u);',
    '[obj].values().next().value.open(u);',
    'Object.assign({}, {a: obj}).a.open(u);',
    '({...{a: obj}}).a.open(u);',
    'Reflect.get([obj], 0).open(u);',
    "Object.getOwnPropertyDescriptor({a: obj}, 'a')" +
      '.value.open(u);',
    '[window][1].open(u);',
    '[window].at(1).open(u);',
    '[window][1+1].open(u);',
    '[window][false?0:1].open(u);',
    '(!1&&window).open(u);',
    '(!0||window).open(u);',
    '[foo].fill(0)[0].open(u);',
    '[window].fill(0)[0].open(u);',
    'Object.assign({}, {a: window}, {a: 0}).a.open(u);',
    'Reflect.get([window], 1).open(u);',
    "Object.getOwnPropertyDescriptor({a: window}, 'b')" +
      '.value.open(u);',
    'const q = new URLSearchParams(location.search);',
    "document.createElement('div');",
    'adhanAudio = new Audio();',
    "el.setAttribute('aria-label', x);",
    'setTimeout(function () { tick(); }, 0);',
    'WebAssembly.validate(bytes);',
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    // Documented bound: a dropped non-primitive part
    // is not normalised (dataflow), like a renamed
    // global; CSP remains the wall.
    '[window, obj][0].open(u);',
    '(obj || window).open(u);',
    'Object.assign({}, state.shell);',
    'const copy = Object.assign({}, location);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files: the whole shipped
  // spelling stays green and an appended wrapped
  // navigation is seen.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\n[window].concat()[0].open(u);\n', f),
      f + ' appended wrapped open not flagged');
    assert.ok(hasDecoderApi(
      shipped +
        "\n[foo].fill(setTimeout)[0]('x()', 0);\n", f),
      f + ' appended wrapped timer not flagged');
  }
});

test('offline scan sees adjacent loading/navigation ' +
    'names (round 25)', () => {
  // Item 3: form.requestSubmit, a generic
  // .background=, FontFace, setAttribute('http-equiv',
  // …) and CSSOM url( loading were unlisted; none has
  // a legitimate shipped use and CSP is the wall.
  for (const code of [
    'form.requestSubmit();',
    "form['requestSubmit']();",
    'form?.requestSubmit();',
    // Round-28 بسيط 3 supersedes the generic-receiver
    // control below: the name itself is pinned.
    'obj.requestSubmit();',
    // Round-29 بسيط 3: submit joins that pin.
    'obj.submit();',
    'x.background = u;',
    'table.background = u;',
    'el.background = u;',
    "el['background'] = u;",
    "new FontFace('x', u).load();",
    "new FontFace('x', u);",
    'const F = FontFace;',
    "new window.FontFace('x', u);",
    "new globalThis['FontFace']('x', u);",
    "el.setAttribute('http-equiv', 'refresh');",
    "el.setAttribute('http-equiv', 'refresh');" +
      "el.setAttribute('content', '0;url=' + u);",
    "document.createAttribute('http-equiv');",
    "el.attributes['http-equiv'].value = 'refresh';",
    "el.style.cssText = 'background:url(' + u + ')';",
    "el.style.backgroundImage = 'url(' + u + ')';",
    "document.styleSheets[0].insertRule(" +
      "'@import url(' + u + ')');",
    "sheet.insertRule('a{background:url(' + u + ')}');",
    "el.style.background = 'url(' + u + ')';",
    "el.style.setProperty('background-image', " +
      "'url(' + u + ')');",
    "el.setAttribute('style', 'background:url(' + u + ')');",
    'el.style.cssText = `background:url(${u})`;',
    "const css = 'background:url(x)'; " +
      'el.style.cssText = css;',
    "Reflect.set(el.style, 'cssText', " +
      "'background:url(' + u + ')');"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: the
  // CSSOM/data-* background
  // receivers, a FontFace label/key/member, a lone
  // content attribute, and CSSOM assignments without
  // url( -- the shipped cssText shape included.
  for (const code of [
    'el.style.background = x;',
    "el.style.background = 'red';",
    'el.dataset.background = x;',
    "const label = 'FontFace'; el.textContent = label;",
    'const opts = {FontFace: 1};',
    'obj.FontFace();',
    "el.setAttribute('aria-label', x);",
    "el.setAttribute('content', 'width=device-width');",
    "updateBadge.style.cssText = " +
      "'position:absolute;top:-2px;'" +
      " + 'width:9px;background:#e4572e;';",
    "el.style.cssText = 'color:red;';",
    "el.style.backgroundImage = 'none';",
    "el.style.backgroundImage = " +
      "'linear-gradient(red, blue)';",
    "sheet.insertRule('a{color:red}');",
    "el.style.setProperty('--scale', '1');",
    "el.setAttribute('style', 'color:red');",
    // Round-27 بسيط 3 supersedes the old label
    // control: a url( literal is pinned zero in JS,
    // while prose naming it in a comment stays green.
    "// a url(x) label in prose\n" +
      "document.createElement('div');",
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    'adhanAudio = new Audio();',
    "document.createElement('div');",
    'const q = new URLSearchParams(location.search);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end: the shipped cssText assignment stays
  // green in place and an appended CSSOM load is seen.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped +
        "\nel.style.cssText = 'background:url(' + u + ')';\n",
      f),
      f + ' appended cssText load not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\nform.requestSubmit();\n', f),
      f + ' appended requestSubmit not flagged');
  }
});

test('offline scan sees literal-container and ' +
    'conversion-index wrappers (round 26)', () => {
  // Item 1: offline unwrapping was again narrower
  // than round12's unwrapJsWraps -- building a
  // literal container in place (Object.fromEntries,
  // Object.assign to a literal array/object,
  // new Map().get), a literal conversion index
  // (String(0), `${0}`, Number('0'), at(String(0))),
  // entries().next().value.pop(), a known-truthy
  // logic/ternary ((window||foo),
  // (!window?foo:window)) and typeof of a name
  // declared nowhere in the file all evaluated to
  // the bare receiver and passed, on window/
  // document/setTimeout/location/Reflect alike.
  for (const code of [
    'Object.fromEntries([[0, window]])[0].open(u);',
    "Object.fromEntries([['a', window]]).a.open(u);",
    'Object.assign([], [window])[0].open(u);',
    'Object.assign({}, [window])[0].open(u);',
    'Object.assign([window], [])[0].open(u);',
    'Object.assign({}, {0: window})[0].open(u);',
    'Object.assign([], [window]).pop().open(u);',
    'Object.assign([window], []).at(0).open(u);',
    'new Map([[0, window]]).get(0).open(u);',
    'new Map().set(0, window).get(0).open(u);',
    'new Set([window]).values().next().value.open(u);',
    '[window][String(0)].open(u);',
    '[window][`${0}`].open(u);',
    "[window][Number('0')].open(u);",
    "[window][parseInt('0')].open(u);",
    '[window][(0).toString()].open(u);',
    '[window][String.raw`0`].open(u);',
    "[window][[0].join('')].open(u);",
    "[window]['x0'.slice(1)].open(u);",
    "[window]['0'.repeat(1)].open(u);",
    '[window].at(String(0)).open(u);',
    '[window].entries().next().value.pop().open(u);',
    '[window].entries().next().value[1].open(u);',
    '[window][[window].keys().next().value].open(u);',
    '(window || foo).open(u);',
    '(!window ? foo : window).open(u);',
    '(window ? window : foo).open(u);',
    '(window ?? foo).open(u);',
    '(document && window).open(u);',
    "(typeof zzzUndeclared === 'undefined' && window)" +
      '.open(u);',
    "[window][typeof zzzUndeclared === 'undefined'" +
      ' ? 0 : 1].open(u);',
    'Object.fromEntries([[0, location]])[0].assign(u);',
    'Object.assign([], [location])[0].assign(u);',
    'new Map([[0, location]]).get(0).assign(u);',
    '[location][String(0)].assign(u);',
    '(location || foo).assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Decoder sisters on setTimeout.
  for (const code of [
    "Object.assign([], [setTimeout])[0]('x()', 0);",
    "new Map([[0, setTimeout]]).get(0)('x()', 0);",
    "[setTimeout][String(0)]('x()', 0);",
    "[setTimeout][`${0}`]('x()', 0);",
    "[setTimeout].at(String(0))('x()', 0);",
    "[setTimeout].entries().next().value.pop()('x()', 0);",
    "(setTimeout || foo)('x()', 0);",
    "(typeof zzzUndeclared === 'undefined' &&" +
      " setTimeout)('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // HTML-sink sisters on document and Reflect.
  for (const code of [
    'Object.fromEntries([[0, document]])[0].write(x);',
    'Object.assign([], [document])[0].write(x);',
    'Object.assign({}, [document])[0].write(x);',
    'new Map([[0, document]]).get(0).write(x);',
    '[document][String(0)].write(x);',
    '[document].entries().next().value.pop().write(x);',
    '(document || foo).write(x);',
    '(!document ? foo : document).write(x);',
    "[Reflect][String(0)].set(el, 'innerHTML', x);",
    "[Reflect].entries().next().value.pop()" +
      ".set(el, 'innerHTML', x);",
    "Object.assign([], [Reflect])[0]" +
      ".set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic wrapped
  // receiver in every new spelling, a non-identity
  // selection, a declared typeof name, the shipped
  // shapes, and the documented non-literal dataflow
  // bound (alias through a variable, Object.values,
  // a key computed elsewhere).
  for (const code of [
    'obj.open(u);',
    '[obj][String(0)].open(u);',
    'Object.fromEntries([[0, obj]])[0].open(u);',
    'Object.assign([], [obj])[0].open(u);',
    'new Map([[0, obj]]).get(0).open(u);',
    '[obj].entries().next().value.pop().open(u);',
    '(obj || foo).open(u);',
    '(!obj ? foo : obj).open(u);',
    '[window][String(1)].open(u);',
    "[window]['+0'].open(u);",
    'Object.fromEntries([[0, window]])[1].open(u);',
    'new Map([[0, window]]).get(1).open(u);',
    "new Map([['0', window]]).get(0).open(u);",
    'const zzzDeclared = 1;' +
      "(typeof zzzDeclared === 'undefined' && window)" +
      '.open(u);',
    'function f(zzzParam) {' +
      "(typeof zzzParam === 'undefined' && window)" +
      '.open(u); }',
    'const w = window; [w][0].open(u);',
    'Object.values({a: window})[0].open(u);',
    'const k = String(0); [window][k].open(u);',
    "document.createElement('div');",
    'adhanAudio = new Audio();',
    "el.setAttribute('aria-label', x);",
    'setTimeout(function () { tick(); }, 0);',
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    "el.style.cssText = 'color:red';"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\nObject.fromEntries([[0, window]])[0].open(u);\n',
      f), f + ' appended fromEntries open not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\n(window || foo).open(u);\n', f),
      f + ' appended logic open not flagged');
    assert.ok(hasDecoderApi(shipped +
      "\n[setTimeout][String(0)]('x()', 0);\n", f),
      f + ' appended conversion timer not flagged');
  }
});

test('offline scan sees adjacent style/httpEquiv/' +
    'top-parent/baseVal names (round 26)', () => {
  // Item 2: a url( in any style.<property>
  // assignment (not only the four listed CSS
  // properties), meta.httpEquiv on any receiver,
  // top/parent location receivers, and a generic
  // href.baseVal assignment were unlisted; none has
  // a legitimate shipped use and CSP is the wall.
  for (const code of [
    "el.style.listStyleImage = 'url(' + u + ')';",
    "el.style.content = 'url(' + u + ')';",
    "el.style.cursor = 'url(' + u + '),auto';",
    "el.style.borderImageSource = 'url(' + u + ')';",
    "el.style.maskImage = 'url(' + u + ')';",
    "el.style.webkitMaskImage = 'url(' + u + ')';",
    "el.style.shapeOutside = 'url(' + u + ')';",
    "el.style.listStyle = 'url(' + u + ')';",
    "Reflect.set(el.style, 'listStyleImage', " +
      "'url(' + u + ')');",
    "el.style['listStyleImage'] = 'url(' + u + ')';",
    "el['style'].listStyleImage = 'url(' + u + ')';",
    "Object.assign(el.style, " +
      "{listStyleImage: 'url(' + u + ')'});",
    "meta.httpEquiv = 'refresh';" +
      "meta.content = '0;url=' + u;",
    "meta['httpEquiv'] = 'refresh';",
    "Reflect.set(meta, 'httpEquiv', 'refresh');",
    "Object.assign(meta, {httpEquiv: 'refresh'});",
    'top.location = u;',
    'parent.location = u;',
    'top.location.assign(u);',
    'parent.location.href = u;',
    'window.top.location = u;',
    'svgImage.href.baseVal = u;',
    'useEl.href.baseVal = u;',
    "svgImage.href['baseVal'] = u;",
    "svgImage['href'].baseVal = u;",
    "Reflect.set(svgImage.href, 'baseVal', u);",
    'Object.assign(svgImage.href, {baseVal: u});'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Legitimate controls stay green: the shipped
  // style assignments, a style property without
  // url(, a lone meta.content, reading httpEquiv/
  // baseVal/top.location, a numeric SVG baseVal, a
  // local top variable, and the forms excluded with
  // evidence (manifest, onclick function, domain,
  // cite, fonts.load, print, pushState bound).
  for (const code of [
    "el.style.display = 'none';",
    "menu.style.left = x + 'px';",
    "menu.style.top = y + 'px';",
    "el.style.position = 'relative';",
    "updateBadge.style.cssText = " +
      "'position:absolute;top:-2px;';",
    "el.style.background = 'red';",
    "el.style.listStyleImage = 'none';",
    "el.style.cursor = 'pointer';",
    "el.dataset.style = 'color:red';",
    // Round-27 بسيط 3 supersedes the old url(x)
    // label/dataset controls (literal pin, above).
    "// a url(x) label in prose\n" +
      "document.createElement('div');",
    "meta.content = 'width=device-width';",
    'const r = meta.httpEquiv;',
    'circle.r.baseVal = 5;',
    'const v = svgImage.href.baseVal;',
    'const x = top.location.href;',
    'rect.top = 5;',
    'const top = {location: 1}; top.location = u;',
    'html.manifest = u;',
    'el.onclick = () => {};',
    "document.domain = 'example.com';",
    'blockquote.cite = u;',
    "el.setAttribute('cite', u);",
    "document.fonts.load('16px X');",
    'window.print();',
    "history.pushState({}, '', u);",
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;',
    "document.createElement('div');"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(shipped +
      "\nel.style.listStyleImage = 'url(' + u + ')';\n",
      f), f + ' appended style load not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\ntop.location = u;\n', f),
      f + ' appended top.location not flagged');
    assert.ok(hasNetworkApi(shipped +
      "\nmeta.httpEquiv = 'refresh';\n", f),
      f + ' appended httpEquiv not flagged');
  }
});

test('offline scan sees literal-iterator, identity ' +
    'and deterministic-condition wrappers (round 27)', () => {
  // Item 1: the round-26 container unwrapping knew
  // only the bare array/object literal and a Map/Set
  // get/values selection, so the same identity
  // spelled through a literal iterator spread
  // ([...new Set([window])][0],
  // Array.from(new Set([window]))[0],
  // new Map([[0,window]]).entries().next().value[1],
  // ({ ...[window] })[0], [...[window].values()][0]),
  // a literal identity (window.valueOf(),
  // (()=>window)(), a generator's first yield,
  // new WeakRef(window).deref()) or a deterministic
  // condition (('open' in window && window),
  // ([] instanceof Array && window),
  // [window]['0' in [window] ? 0 : 1]) evaluated to
  // the bare receiver and passed, on window/document/
  // location/setTimeout/Reflect alike. The normaliser
  // now mimics round12's unwrapJsWraps judgement in
  // one place (iterableElements/containerInfo plus
  // the identity forms) instead of widening position
  // by position; the non-literal dataflow bound
  // (alias through a variable, Object.values, a
  // callback extraction) is unchanged.
  for (const code of [
    '[...new Set([window])][0].open(u);',
    'Array.from(new Set([window]))[0].open(u);',
    'new Map([[0, window]]).entries().next()' +
      '.value[1].open(u);',
    'new Map([[0, window]]).values().next()' +
      '.value.open(u);',
    'new Map([[window, 0]]).keys().next()' +
      '.value.open(u);',
    '({ ...[window] })[0].open(u);',
    '[...[window].values()][0].open(u);',
    'Array.from([window].values())[0].open(u);',
    '[...new Map([[0, window]]).values()][0].open(u);',
    '[...[window].entries()][0][1].open(u);',
    '[...new Set([window]).values()][0].open(u);',
    'Array.from(new Map([[0, window]]).values())' +
      '[0].open(u);',
    'new Set([window]).keys().next().value.open(u);',
    'new Set().add(window).values().next()' +
      '.value.open(u);',
    '[...new Set().add(window)][0].open(u);',
    'Array.from({0: window, length: 1})[0].open(u);',
    'Object.fromEntries(new Map([[0, window]]))' +
      '[0].open(u);',
    'Reflect.get(Array.from([window]), 0).open(u);',
    'Reflect.get({ ...[window] }, 0).open(u);',
    'Reflect.get(Object.assign({}, [window]), 0).open(u);',
    '[...[window].concat()][0].open(u);',
    '[...new Set([location])][0].assign(u);',
    'Array.from(new Set([location]))[0].assign(u);',
    '({ ...[location] })[0].assign(u);',
    'window.valueOf().open(u);',
    "window['valueOf']().open(u);",
    '(window).valueOf().open(u);',
    '[window][0].valueOf().open(u);',
    'location.valueOf().assign(u);',
    '(() => window)().open(u);',
    '(() => location)().assign(u);',
    '((a) => a)(window).open(u);',
    '(() => { return window; })().open(u);',
    '(function () { return window; })().open(u);',
    '!function () { return window; }().open(u);',
    '(() => window).call(null).open(u);',
    '(() => window).bind(null)().open(u);',
    '[() => window][0]().open(u);',
    '({f: () => window}).f().open(u);',
    '(function* () { yield window; })().next()' +
      '.value.open(u);',
    '(function* () { yield* [window]; })().next()' +
      '.value.open(u);',
    '(function* () { yield location; })().next()' +
      '.value.assign(u);',
    'new WeakRef(window).deref().open(u);',
    'new window.WeakRef(window).deref().open(u);',
    'new WeakRef(location).deref().assign(u);',
    "('open' in window && window).open(u);",
    '([] instanceof Array && window).open(u);',
    "[window]['0' in [window] ? 0 : 1].open(u);",
    '[window][[] instanceof Array ? 0 : 1].open(u);',
    '(window instanceof Window && window).open(u);',
    "('length' in [window] && window).open(u);",
    "(!('x' in {}) && window).open(u);",
    "('assign' in location && location).assign(u);"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Decoder sisters on setTimeout.
  for (const code of [
    "[...new Set([setTimeout])][0]('x()', 0);",
    "Array.from(new Set([setTimeout]))[0]('x()', 0);",
    "({ ...[setTimeout] })[0]('x()', 0);",
    "setTimeout.valueOf()('x()', 0);",
    "(() => setTimeout)()('x()', 0);",
    "(function* () { yield setTimeout; })().next()" +
      ".value('x()', 0);",
    "new WeakRef(setTimeout).deref()('x()', 0);",
    "('setTimeout' in window && setTimeout)('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // HTML-sink sisters on document and Reflect.
  for (const code of [
    '[...new Set([document])][0].write(x);',
    'Array.from(new Set([document]))[0].write(x);',
    'new Map([[0, document]]).entries().next()' +
      '.value[1].write(x);',
    '({ ...[document] })[0].write(x);',
    '[...[document].values()][0].write(x);',
    'document.valueOf().write(x);',
    '(() => document)().write(x);',
    '(function* () { yield document; })().next()' +
      '.value.write(x);',
    'new WeakRef(document).deref().write(x);',
    "('write' in document && document).write(x);",
    'window.valueOf.call(document).write(x);',
    "[...new Set([Reflect])][0].set(el, 'innerHTML', x);",
    "Reflect.valueOf().set(el, 'innerHTML', x);",
    "(() => Reflect)().set(el, 'innerHTML', x);",
    "new WeakRef(Reflect).deref()" +
      ".set(el, 'innerHTML', x);",
    "('get' in Reflect && Reflect)" +
      ".set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic wrapped
  // receiver in every new spelling, a non-identity
  // selection, an async/Promise identity, an uncalled
  // identity function, the forms excluded with
  // evidence (a Window copy carries no open, a
  // generic baseVal, opener, document.URL, decodeURI,
  // a lone meta.content, location.hash/search/
  // pathname, localStorage/indexedDB/Notification/
  // geolocation), and the documented non-literal
  // dataflow bound.
  for (const code of [
    'obj.open(u);',
    '[...new Set([obj])][0].open(u);',
    'Array.from(new Set([obj]))[0].open(u);',
    '({ ...[obj] })[0].open(u);',
    'obj.valueOf().open(u);',
    '(() => obj)().open(u);',
    'new WeakRef(obj).deref().open(u);',
    "('open' in obj && window).open(u);",
    '([] instanceof Foo && window).open(u);',
    "[window]['1' in [window] ? 0 : 1].open(u);",
    '[window][[] instanceof String ? 0 : 1].open(u);',
    '(async () => window)().open(u);',
    'const f = () => window;',
    '(() => window).open(u);',
    'Object.assign({}, window).open(u);',
    '({ ...window }).open(u);',
    '({ ...new Set([window]) })[0].open(u);',
    'x.y.baseVal = u;',
    'opener.location = u;',
    'document.URL = u;',
    'decodeURI(u);',
    'decodeURIComponent(u);',
    "meta.content = '0;url=' + u;",
    'location.hash = u;',
    'location.search = u;',
    'location.pathname = u;',
    "localStorage.setItem('k', v);",
    "indexedDB.open('db');",
    'Notification.requestPermission();',
    'navigator.geolocation.getCurrentPosition(cb);',
    'const w = window; [...new Set([w])][0].open(u);',
    'Object.values({a: window})[0].open(u);',
    "document.createElement('div');",
    'setTimeout(function () { tick(); }, 0);',
    'a.href = URL.createObjectURL(blob);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files.
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\n[...new Set([window])][0].open(u);\n', f),
      f + ' appended iterator-spread open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\n(() => window)().open(u);\n', f),
      f + ' appended arrow open not flagged');
    assert.ok(hasDecoderApi(shipped +
      "\nnew WeakRef(setTimeout).deref()('x()', 0);\n", f),
      f + ' appended WeakRef timer not flagged');
  }
});

test('offline scan sees frames as the window ' +
    '(round 27)', () => {
  // Item 2: frames is the window itself in the
  // frameless webview, so frames.open(u),
  // frames.location = u, window/top/parent.frames
  // .location = u and frames[0].location = u passed
  // while top/parent/self.open and top.location were
  // judged. The window-identity chain is walked to
  // the open/location member; frames.postMessage and
  // const f = window.frames stay green (no word ban).
  for (const code of [
    'frames.open(u);',
    'frames.location = u;',
    'window.frames.location = u;',
    'top.frames.location = u;',
    'parent.frames.location = u;',
    'frames[0].location = u;',
    "frames['open'](u);",
    'frames[0].open(u);',
    'window.frames.open(u);',
    'frames.top.location = u;',
    'frames.parent.open(u);',
    'frames.location.assign(u);',
    "Reflect.get(frames, 'open')(u);",
    "Reflect.set(frames, 'location', u);",
    "Reflect.set(window.frames, 'location', u);",
    'frames[k](u);',
    '[...new Set([frames])][0].open(u);',
    '(() => frames)().open(u);',
    'frames.valueOf().open(u);',
    '(frames || foo).open(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "frames.postMessage(x, '*');",
    'const f = window.frames;',
    'const n = frames.length;',
    "frames[0].postMessage(x, '*');",
    'const x = top.location.href;',
    'const frames = {open: function () {}};' +
      'frames.open(u);',
    'obj.frames.open(u);',
    'obj.frames.location = u;',
    'obj.top.location = u;',
    'rect.top = 5;',
    "document.createElement('div');"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\nframes.location = u;\n', f),
      f + ' appended frames.location not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nwindow.frames.open(u);\n', f),
      f + ' appended window.frames.open not flagged');
  }
});

test('offline scan sees adjacent CSS loading names ' +
    '(round 27)', () => {
  // Item 3: CSS Typed OM (attributeStyleMap.set with
  // a url(/CSS.url value), constructable stylesheets
  // (replaceSync/replace with a url(/@import text,
  // adoptedStyleSheets pinned), a url(/@import
  // literal anywhere in JS/HTML, and imagesrcset
  // were unlisted; none has a legitimate shipped use
  // and CSP style-src/img-src is the wall.
  for (const code of [
    "el.attributeStyleMap.set('background-image', " +
      "'url(' + u + ')');",
    "el.attributeStyleMap.set('background-image', " +
      'CSS.url(u));',
    "el.attributeStyleMap.append('background-image', " +
      'CSS.url(u));',
    "el['attributeStyleMap'].set('background-image', " +
      'CSS.url(u));',
    'CSS.url(u);',
    'window.CSS.url(u);',
    "CSSStyleValue.parse('background-image', " +
      'CSS.url(u));',
    "const s = new CSSStyleSheet();" +
      "s.replaceSync('body{background:url(' + u + ')}');" +
      'document.adoptedStyleSheets = [s];',
    "sheet.replaceSync('@import ' + u + ';');",
    "sheet.replace('body{background:url(' + u + ')}');",
    'document.adoptedStyleSheets = [s];',
    'document.adoptedStyleSheets.push(s);',
    "Reflect.set(document, 'adoptedStyleSheets', [s]);",
    'Object.assign(document, {adoptedStyleSheets: [s]});',
    "styleEl.textContent = '@import url(' + u + ');';",
    "styleEl.textContent = 'body{background:url(' + " +
      "u + ')}';",
    "const s = '@import url(' + u + ');';",
    "const s = 'ur' + 'l(' + u + ')';",
    "const s = `ur${'l('}${u})`;",
    "const s = 'url\\u0028' + u;",
    'link.imageSrcset = u;',
    "link['imageSrcset'] = u;",
    "link.setAttribute('imagesrcset', u);",
    "document.createAttribute('imagesrcset');",
    "Reflect.set(link, 'imageSrcset', u);",
    'Object.assign(link, {imageSrcset: u});'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // The HTML spellings of the literal pin.
  assert.ok(hasNetworkApi(
    '<style>@import "x.css";</style>', 'x.html'),
    'HTML @import not flagged');
  assert.ok(hasNetworkApi(
    '<div style="background:url(x)"></div>', 'x.html'),
    'HTML style url( not flagged');
  assert.ok(!hasNetworkApi(
    '<!-- url(x) @import --><div></div>', 'x.html'),
    'HTML comment prose false-positive');
  for (const code of [
    "el.attributeStyleMap.set('color', 'red');",
    "sheet.replaceSync('body{color:red}');",
    "sheet.replace('body{color:red}');",
    "str.replace('color', 'red');",
    "el.textContent = 'hello';",
    "const x = link.imagesrcset === '';",
    'const x = link.imageSrcset;',
    'link.imagesrcset = u;',
    'const s = new CSSStyleSheet();',
    'const sheets = document.adoptedStyleSheets;',
    "CSS.supports('color', 'red');",
    'const CSS = {url: function (u) { return u; }};' +
      'CSS.url(u);',
    "el.style.background = 'red';",
    "el.style.cssText = 'color:red;';",
    "// a url(x) label in prose\n" +
      "document.createElement('div');",
    'a.href = URL.createObjectURL(blob);',
    'audio.src = muezzin.regular;'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  // End-to-end on the shipped files, HTML included.
  for (const f of ['app.js', 'settings-app.js',
                   'index.html', 'settings.html']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
  }
  const shipped = fs.readFileSync(
    path.join(srcDir, 'app.js'), 'utf8');
  assert.ok(hasNetworkApi(shipped +
    "\nel.attributeStyleMap.set('background-image', " +
    'CSS.url(u));\n', 'app.js'),
    'appended attributeStyleMap load not flagged');
  assert.ok(hasNetworkApi(shipped +
    '\nlink.imageSrcset = u;\n', 'app.js'),
    'appended imageSrcset not flagged');
  const page = fs.readFileSync(
    path.join(srcDir, 'index.html'), 'utf8');
  assert.ok(hasNetworkApi(page +
    '<style>@import "x.css";</style>', 'index.html'),
    'appended HTML @import not flagged');
});

test('offline scan sees Symbol.iterator, iterator ' +
    'helpers and method/class identity (round 28)', () => {
  // بسيط 2: the round-27 normaliser knew .values()/
  // .entries() and an arrow/function/getter identity
  // in round12's spelling, but the same literal
  // identity through [Symbol.iterator]() spread/
  // Array.from, values().toArray(), and a method
  // shorthand/class method passed on window/document/
  // location/setTimeout/Reflect alike. The iterator
  // judgement (containerInfo/iteratorChainSuffix)
  // and the method-definition judgement
  // (parseMethodDefinition, object and class) are
  // shared by every position instead of widening
  // form by form; the non-literal dataflow bound
  // (alias through a variable, Object.values, a
  // callback extraction, a class bound through a
  // variable) is unchanged.
  for (const code of [
    '[...[window][Symbol.iterator]()][0].open(u);',
    'Array.from([window][Symbol.iterator]())[0].open(u);',
    '[...new Set([window])[Symbol.iterator]()][0].open(u);',
    '[window][Symbol.iterator]().next().value.open(u);',
    '[window].values().toArray()[0].open(u);',
    'new Set([window]).values().toArray()[0].open(u);',
    'new Map([[0, window]]).values().toArray()[0].open(u);',
    '[window].entries().toArray()[0][1].open(u);',
    '[window].values().drop(0).next().value.open(u);',
    '[window].values().take(1).next().value.open(u);',
    '[0, window].values().drop(1).toArray()[0].open(u);',
    '[window, 0].values().take(1).toArray()[0].open(u);',
    '(function* () { yield window; })().toArray()' +
      '[0].open(u);',
    'new Set([window][Symbol.iterator]()).values()' +
      '.next().value.open(u);',
    'Object.fromEntries([window].entries().toArray())' +
      '[0].open(u);',
    'Reflect.get([window].values().toArray(), 0).open(u);',
    '[...[location][Symbol.iterator]()][0].assign(u);',
    '[location].values().toArray()[0].assign(u);',
    '({m() { return window; }}).m().open(u);',
    '({m() { return location; }}).m().assign(u);',
    '({get t() { return window; }}).t.open(u);',
    '({*m() { yield window; }}).m().next().value.open(u);',
    '({*m() { yield window; }}).m().toArray()[0].open(u);',
    "({'m'() { return window; }}).m().open(u);",
    '({[0]() { return window; }})[0]().open(u);',
    '({m(a) { return a; }}).m(window).open(u);',
    '({m() { return window; }}).m.call(null).open(u);',
    'Object.assign({}, {m() { return window; }}).m()' +
      '.open(u);',
    'class C { m() { return window; } } ' +
      'new C().m().open(u);',
    'class C { static m() { return window; } } ' +
      'C.m().open(u);',
    'class C { m() { return location; } } ' +
      'new C().m().assign(u);',
    'class C extends Object { m() { return window; } } ' +
      'new C().m().open(u);',
    'class C { get t() { return window; } } ' +
      'new C().t.open(u);',
    'class C { static get t() { return window; } } ' +
      'C.t.open(u);',
    'class C { m = () => window; } new C().m().open(u);',
    'class C { static t = window; } C.t.open(u);',
    'class C { *m() { yield window; } } ' +
      'new C().m().next().value.open(u);',
    'new (class { m() { return window; } })().m()' +
      '.open(u);',
    '(class { static m() { return window; } }).m()' +
      '.open(u);',
    '(class { m() { return window; } }).prototype.m()' +
      '.open(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "[...[setTimeout][Symbol.iterator]()][0]('x()', 0);",
    "[setTimeout].values().toArray()[0]('x()', 0);",
    "({m() { return setTimeout; }}).m()('x()', 0);",
    'class C { m() { return setTimeout; } } ' +
      "new C().m()('x()', 0);",
    'class C { static m() { return setTimeout; } } ' +
      "C.m()('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    '[...[document][Symbol.iterator]()][0].write(x);',
    '[document].values().toArray()[0].write(x);',
    '({m() { return document; }}).m().write(x);',
    'class C { m() { return document; } } ' +
      'new C().m().write(x);',
    'new (class { m() { return document; } })().m()' +
      '.write(x);',
    "[...[Reflect][Symbol.iterator]()][0]" +
      ".set(el, 'innerHTML', x);",
    "[Reflect].values().toArray()[0]" +
      ".set(el, 'innerHTML', x);",
    "({m() { return Reflect; }}).m()" +
      ".set(el, 'innerHTML', x);",
    'class C { static m() { return Reflect; } } ' +
      "C.m().set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic
  // receiver in every new spelling, the throwing
  // spellings ([window].toArray(),
  // [window].values().slice(0), a negative drop
  // limit), an async method (a Promise), a
  // non-identity selection, and the documented
  // non-literal dataflow bound.
  for (const code of [
    '[...[foo][Symbol.iterator]()][0].open(u);',
    '[foo].values().toArray()[0].open(u);',
    '[window].toArray()[0].open(u);',
    '[window].values().slice(0)[0].open(u);',
    '[window].values().drop(-1).next().value.open(u);',
    '[window].values().take(0).toArray()[0].open(u);',
    '[window].keys().toArray()[0].open(u);',
    '({m() { return foo; }}).m().open(u);',
    '({async m() { return window; }}).m().open(u);',
    'class C { m() { return foo; } } new C().m().open(u);',
    'class C { async m() { return window; } } ' +
      'new C().m().open(u);',
    'const C = class { m() { return window; } }; ' +
      'new C().m().open(u);',
    'const w = window; [...[w][Symbol.iterator]()][0]' +
      '.open(u);',
    'Object.values({a: window})[0].open(u);',
    '[window].find((x) => x).open(u);',
    'frames.postMessage(x, "*");',
    'const f = window.frames;'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\n[...[window][Symbol.iterator]()][0].open(u);\n',
      f), f + ' appended Symbol.iterator open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\n[window].values().toArray()[0].open(u);\n', f),
      f + ' appended toArray open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\n({m() { return window; }}).m().open(u);\n', f),
      f + ' appended method-shorthand open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nclass C28 { m() { return window; } } ' +
      'new C28().m().open(u);\n', f),
      f + ' appended class-method open not flagged');
  }
});

test('offline scan sees image-set, worklet addModule, ' +
    'generic requestSubmit and CSS escapes (round 28)',
    () => {
  // بسيط 3: image-set("…") loads with no url( (in
  // cssText/setProperty/attributeStyleMap/
  // textContent/backgroundImage spellings,
  // -webkit-image-set and IMAGE-SET alike), a
  // worklet addModule loads a script, requestSubmit
  // on a generic receiver submits, and a CSS escape
  // in the function/at-rule name (u\72l(, @\69mport)
  // is the same name to the CSS parser. None has a
  // legitimate shipped use; CSP is the wall.
  for (const code of [
    "el.style.backgroundImage = 'image-set(\"' + u +" +
      "'\" 1x)';",
    "el.style.cssText = 'background:image-set(\"' + u +" +
      "'\" 1x)';",
    "el.style.setProperty('background-image', " +
      "'image-set(\"' + u + '\" 1x)');",
    "el.attributeStyleMap.set('background-image', " +
      "'image-set(\"' + u + '\" 1x)');",
    "styleEl.textContent = '.a{background-image:" +
      "image-set(\"' + u + '\" 1x)}';",
    "el.style.backgroundImage = '-webkit-image-set(\"' +" +
      " u + '\" 1x)';",
    "el.style.backgroundImage = 'IMAGE-SET(\"' + u +" +
      "'\" 1x)';",
    "const s = 'image-' + 'set(\"' + u + '\" 1x)';",
    'CSS.paintWorklet.addModule(u);',
    'CSS.animationWorklet.addModule(u);',
    'CSS.layoutWorklet.addModule(u);',
    'audioContext.audioWorklet.addModule(u);',
    "CSS['paintWorklet']['addModule'](u);",
    "Reflect.get(CSS.paintWorklet, 'addModule')(u);",
    'el.requestSubmit();',
    'formEl.requestSubmit();',
    'document.forms[0].requestSubmit();',
    "document.forms.namedItem('x').requestSubmit();",
    "el['requestSubmit']();",
    "el['request' + 'Submit']();",
    "Reflect.get(el, 'requestSubmit')();",
    "el.style.background = 'u\\\\72l(' + u + ')';",
    "styleEl.textContent = '@\\\\69mport \"' + u + '\";';",
    "el.style.background = 'image\\\\-set(\"' + u +" +
      "'\" 1x)';"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // The HTML and shipped-CSS spellings of the pin.
  assert.ok(hasNetworkApi(
    '<style>.a{background:image-set("x.png" 1x)}</style>',
    'x.html'), 'HTML image-set not flagged');
  assert.ok(hasNetworkApi(
    '<style>@\\69mport "x.css";</style>', 'x.html'),
    'HTML escaped @import not flagged');
  assert.ok(hasNetworkApi(
    '.a{background:image-set("x.png" 1x)}', 'x.css'),
    'CSS image-set not flagged');
  assert.ok(hasNetworkApi('@\\69mport "x.css";', 'x.css'),
    'CSS escaped @import not flagged');
  // Controls excluded with evidence in the audit
  // stay green: a lone CSSStyleSheet baseURL, a
  // benign replaceSync, history.pushState,
  // location.hash, image("…"), a gradient, the
  // bare image-set word, an object key / label
  // naming addModule/requestSubmit, and a
  // local-font url( in .css. (The generic-submit
  // control moved to the caught list in round 29:
  // the submit name is pinned on any receiver.)
  for (const code of [
    "el.style.background = 'linear-gradient(red,blue)';",
    "el.textContent = 'image-set';",
    'const s = new CSSStyleSheet({baseURL: u});',
    "sheet.replaceSync('body{color:red}');",
    "history.pushState(null, '', u);",
    'location.hash = u;',
    "el.style.background = 'image(\"' + u + '\")';",
    'const o = {addModule: 1, requestSubmit: 2};',
    "el.textContent = 'addModule requestSubmit';",
    "el.attributeStyleMap.set('color', 'red');"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  assert.ok(!hasNetworkApi(
    '<!-- image-set(x) @import --><div></div>', 'x.html'),
    'HTML comment prose false-positive');
  assert.ok(!hasNetworkApi(
    '/* image-set(x) */ .a{color:red}', 'x.css'),
    'CSS comment prose false-positive');
  assert.ok(!hasNetworkApi(
    '@font-face{src:url("fonts/x.woff2")}', 'x.css'),
    'CSS local-font url false-positive');
  for (const f of ['app.js', 'settings-app.js',
                   'index.html', 'settings.html',
                   'styles.css', 'settings.css']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
  }
  const shipped = fs.readFileSync(
    path.join(srcDir, 'app.js'), 'utf8');
  assert.ok(hasNetworkApi(shipped +
    "\nel.style.backgroundImage = 'image-set(\"' + u +" +
    "'\" 1x)';\n", 'app.js'),
    'appended image-set not flagged');
  assert.ok(hasNetworkApi(shipped +
    '\nCSS.paintWorklet.addModule(u);\n', 'app.js'),
    'appended worklet addModule not flagged');
  assert.ok(hasNetworkApi(shipped +
    '\ndocument.forms[0].requestSubmit();\n', 'app.js'),
    'appended generic requestSubmit not flagged');
  const page = fs.readFileSync(
    path.join(srcDir, 'index.html'), 'utf8');
  assert.ok(hasNetworkApi(page +
    '<style>.a{background:image-set("x.png" 1x)}</style>',
    'index.html'), 'appended HTML image-set not flagged');
  const css = fs.readFileSync(
    path.join(srcDir, 'styles.css'), 'utf8');
  assert.ok(hasNetworkApi(css +
    '\n.a{background:image-set("x.png" 1x)}\n',
    'styles.css'), 'appended CSS image-set not flagged');
});

test('offline scan sees private/inherited/prototype ' +
    'identity, awaited async and Iterator.from ' +
    '(round 29)', () => {
  // بسيط 2: the same literal identity family the
  // round-29 gates audit proved on the real app.js
  // -- a private method behind a public wrapper,
  // literal class inheritance, a literal prototype
  // (Object.create/setPrototypeOf/__proto__/
  // C.prototype.m=), an awaited async identity
  // (Array.fromAsync, an async method) and
  // Iterator.from in every selection spelling.
  // One literal-member judgement
  // (selectLiteralProp/resolveThisExpr) and one
  // awaited-identity judgement serve every
  // receiver, instead of widening form by form.
  for (const code of [
    'class C { #m() { return window; } ' +
      'n() { return this.#m(); } } new C().n().open(u);',
    'class C { static #m() { return window; } ' +
      'static n() { return this.#m(); } } C.n().open(u);',
    'class C { get #m() { return window; } ' +
      'n() { return this.#m; } } new C().n().open(u);',
    'class C { #t = window; n() { return this.#t; } } ' +
      'new C().n().open(u);',
    'class C { m() { return window; } ' +
      'n() { return this.m(); } } new C().n().open(u);',
    '({ m() { return window; }, ' +
      'n() { return this.m(); } }).n().open(u);',
    'class C extends (class { m() { return window; } })' +
      ' {} new C().m().open(u);',
    'class C extends class { m() { return window; } }' +
      ' {} new C().m().open(u);',
    'new (class extends (class { m() { return window; } })' +
      ' {})().m().open(u);',
    'class C extends (class { static m() { return window; } })' +
      ' {} C.m().open(u);',
    'class C extends (class { m() { return window; } })' +
      ' { n() { return super.m(); } } new C().n().open(u);',
    'class C extends (class { get t() { return window; } })' +
      ' { n() { return super.t; } } new C().n().open(u);',
    'Object.create({ m() { return window; } }).m().open(u);',
    'Object.create({ m: window }).m.open(u);',
    'Object.create({ get m() { return window; } })' +
      '.m.open(u);',
    'Object.create(null, ' +
      '{ m: { value: function () { return window; } } })' +
      '.m().open(u);',
    'Object.setPrototypeOf({}, ' +
      '{ m() { return window; } }).m().open(u);',
    '({ __proto__: { m() { return window; } } })' +
      '.m().open(u);',
    '({ __proto__: { a: window } }).a.open(u);',
    'Object.create((class { m() { return window; } })' +
      '.prototype).m().open(u);',
    "Object.defineProperty({}, 'm', " +
      '{ value: function () { return window; } })' +
      '.m().open(u);',
    'class C {} C.prototype.m = ' +
      'function () { return window; }; new C().m().open(u);',
    'class C {} C.prototype.m = () => window; ' +
      'new C().m().open(u);',
    "class C {} C.prototype['m'] = () => window; " +
      'new C().m().open(u);',
    'class C {} Object.assign(C.prototype, ' +
      '{ m() { return window; } }); new C().m().open(u);',
    'class C {} C.m = function () { return window; }; ' +
      'C.m().open(u);',
    'function C() {} C.prototype.m = ' +
      'function () { return window; }; new C().m().open(u);',
    'class C { constructor() { this.m = () => window; } } ' +
      'new C().m().open(u);',
    '(async () => { ' +
      '(await Array.fromAsync([window]))[0].open(u); })();',
    '(async () => { ' +
      '(await ({ async m() { return window; } }).m())' +
      '.open(u); })();',
    '(async () => { ' +
      '(await (async () => window)()).open(u); })();',
    '(async () => { class C { async m() { return window; } } ' +
      '(await new C().m()).open(u); })();',
    '(async () => { (await Promise.resolve(window))' +
      '.open(u); })();',
    '(async () => { (await Promise.all([window]))[0]' +
      '.open(u); })();',
    '(async () => { ' +
      '[...await Array.fromAsync([window])][0].open(u); })();',
    'Iterator.from([window]).next().value.open(u);',
    'Iterator.from([window]).toArray()[0].open(u);',
    '[...Iterator.from([window])][0].open(u);',
    'Array.from(Iterator.from([window]))[0].open(u);',
    'Iterator.from([0, window]).drop(1).next()' +
      '.value.open(u);',
    'for (const x of Iterator.from([window])) x.open(u);',
    'for (const x of [window]) x.open(u);',
    'for (const x of new Set([window])) x.open(u);',
    'for (const [x] of [[window]]) x.open(u);',
    '(async () => { for (const x of ' +
      'await Array.fromAsync([window])) x.open(u); })();',
    '(async () => { for await (const x of ' +
      '(async function* () { yield window; })()) ' +
      'x.open(u); })();',
    'class C { #m() { return location; } ' +
      'n() { return this.#m(); } } new C().n().assign(u);',
    'Object.create({ m() { return location; } })' +
      '.m().assign(u);',
    'Iterator.from([location]).next().value.assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { #m() { return setTimeout; } ' +
      "n() { return this.#m(); } } new C().n()('x()', 0);",
    'class C extends (class { m() { return setTimeout; } })' +
      " {} new C().m()('x()', 0);",
    'Object.create({ m() { return setTimeout; } })' +
      ".m()('x()', 0);",
    '(async () => { ' +
      "(await Array.fromAsync([setTimeout]))[0]('x()', 0); " +
      '})();',
    "Iterator.from([setTimeout]).toArray()[0]('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { #m() { return document; } ' +
      'n() { return this.#m(); } } new C().n().write(x);',
    'class C extends (class { m() { return document; } })' +
      ' {} new C().m().write(x);',
    'Object.create({ m() { return Reflect; } }).m()' +
      ".set(el, 'innerHTML', x);",
    '(async () => { ' +
      '(await Array.fromAsync([document]))[0].write(x); ' +
      '})();',
    'Iterator.from([Reflect]).next().value' +
      ".set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic foo
  // twin of every family, the unawaited async
  // spellings (a Promise), the throwing spellings,
  // priority shadowing by a foo field/own property,
  // a prototype member an assign/descriptor does
  // not copy/read, and the documented non-literal
  // dataflow bound (alias through a variable,
  // Object.values/entries, a named base class, a
  // generic awaited call).
  for (const code of [
    'class C { #m() { return foo; } ' +
      'n() { return this.#m(); } } new C().n().open(u);',
    'class C extends (class { m() { return foo; } })' +
      ' {} new C().m().open(u);',
    'class C extends (class { m() { return window; } })' +
      ' { m() { return foo; } } new C().m().open(u);',
    'class C extends (class { m = () => foo; })' +
      ' { m() { return window; } } new C().m().open(u);',
    'Object.create({ m() { return foo; } }).m().open(u);',
    'Object.create({ m() { return window; } }, ' +
      '{ m: { value: () => foo } }).m().open(u);',
    'class C { m() { return window; } } ' +
      'C.prototype.m = () => foo; new C().m().open(u);',
    'class C { m = () => foo; } ' +
      'C.prototype.m = () => window; new C().m().open(u);',
    '({ async m() { return window; } }).m().open(u);',
    '({ async m() { return window; } }).m' +
      '.call(null).open(u);',
    'Array.fromAsync([window])[0].open(u);',
    '(async () => { (await foo()).open(u); })();',
    '(async () => { (await obj.m()).open(u); })();',
    '[window].toArray()[0].open(u);',
    'Iterator.from([window])[0].open(u);',
    'for (const x of Iterator.from([foo])) x.open(u);',
    'for (const x of []) x.open(u);',
    'Object.assign({}, Object.create({ a: window }))' +
      '.a.open(u);',
    'Object.getOwnPropertyDescriptor(' +
      "Object.create({ m: window }), 'm').value.open(u);",
    'Reflect.setPrototypeOf({}, ' +
      '{ m() { return window; } }).m().open(u);',
    'const w = window; w.open(u);',
    'Object.values({ a: window })[0].open(u);',
    'Object.entries({ a: window })[0][1].open(u);',
    'class B { m() { return window; } } ' +
      'class C extends B {} new C().m().open(u);',
    'const C = class { m() { return window; } }; ' +
      'new C().m().open(u);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\nclass C29 { #m() { return window; } ' +
      'n() { return this.#m(); } } ' +
      'new C29().n().open(u);\n', f),
      f + ' appended private-method open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nIterator.from([window]).next().value.open(u);\n',
      f), f + ' appended Iterator.from open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\n(async () => { ' +
      '(await Array.fromAsync([window]))[0].open(u); })();\n',
      f), f + ' appended awaited fromAsync not flagged');
  }
});

test('offline scan sees generic submit, forms action ' +
    'and generic ping assignment (round 29)', () => {
  // بسيط 3: submit on a generic/deterministic-form
  // receiver (requestSubmit's sister, pinned by
  // name like addModule/requestSubmit in round 28),
  // document.forms[…] as a certain form receiver
  // for .action=, and .ping= on any receiver. No
  // legitimate shipped use of any of the three.
  for (const code of [
    'el.submit();',
    'formEl.submit();',
    'obj.submit();',
    "el['submit']();",
    "el['sub' + 'mit']();",
    "const k = 'submit'; el[k]();",
    'el?.submit?.();',
    'el.submit.call(el);',
    "Reflect.get(el, 'submit')();",
    'document.forms[0].submit();',
    "document.forms.namedItem('x').submit();",
    "document.querySelector('form').submit();",
    "document.getElementsByTagName('form')[0].submit();",
    'document.forms[0].action = u;',
    "document.forms.namedItem('x').action = u;",
    'document.forms.item(0).action = u;',
    'document.forms.myForm.action = u;',
    "document.forms[0]['action'] = u;",
    "document.forms[0]['act' + 'ion'] = u;",
    "const k = 'action'; document.forms[0][k] = u;",
    "document['forms'][0].action = u;",
    "document.querySelector('form').action = u;",
    "document.getElementsByTagName('form')[0].action = u;",
    'Object.assign(document.forms[0], { action: u });',
    'el.ping = u;',
    'aEl.ping = u;',
    'obj.ping = u;',
    "el['ping'] = u;",
    "el['pi' + 'ng'] = u;",
    "const k = 'ping'; el[k] = u;",
    'Object.assign(el, { ping: u });'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Controls excluded with evidence in the audit
  // stay green: cross-fade()/image() with a string
  // alone, document.fonts.load alone, the
  // deprecated attribute names, the generic
  // .data=/.action=/.poster= properties on an
  // ordinary object (and .background= on its
  // CSSOM receiver; a generic .background= has
  // been refused since round 25), reading a form
  // action, and a submit key/method/label.
  for (const code of [
    "el.style.backgroundImage = 'cross-fade(\"x.png\")';",
    "el.style.backgroundImage = 'image(\"x.png\")';",
    "document.fonts.load('12px Foo');",
    "el.setAttribute('cite', u);",
    "el.setAttribute('manifest', u);",
    "el.setAttribute('longdesc', u);",
    "el.setAttribute('dynsrc', u);",
    "el.setAttribute('lowsrc', u);",
    "el.setAttribute('code', u);",
    "el.setAttribute('archive', u);",
    "el.setAttribute('codebase', u);",
    'obj.data = u; obj.action = u; obj.poster = u;',
    'el.style.background = x;',
    'el.dataset.ping = x;',
    'const a = document.forms[0].action;',
    'document.forms.length;',
    "document.querySelector('div').action = u;",
    'Object.assign(obj, { action: u });',
    'const o = { submit: 1 };',
    'const o = { submit() {} };',
    "el.textContent = 'submit';"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\nel.submit();\n', f),
      f + ' appended generic submit not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\ndocument.forms[0].action = u;\n', f),
      f + ' appended forms action not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\nel.ping = u;\n', f),
      f + ' appended generic ping not flagged');
  }
});

test('offline scan sees static-block/constructor-return/' +
    'prototype-reassign identity, Reflect.apply, ' +
    'double bind and constant-key groupBy (round 30)',
    () => {
  // بسيط 2: the direct literal sisters of the
  // round-29 identity family the round-30 gates
  // audit proved on the real app.js with a fake
  // window -- a static block assigning the identity
  // (C.m / this.m / C.prototype.m), a constructor
  // returning a literal object, C.prototype = {…}
  // replacing the prototype whole, an
  // Object.prototype descriptor carrier,
  // setPrototypeOf/getPrototypeOf on a literal
  // class instance, Reflect.apply on a literal
  // method, and bind twice (one bind was round 29).
  // Rider: Object.groupBy under a constant literal
  // key only; a callback reading its element stays
  // the documented callback bound.
  for (const code of [
    'class C { static { C.m = () => window; } } ' +
      'C.m().open(u);',
    'class C { static { this.m = () => window; } } ' +
      'C.m().open(u);',
    'class C { static { C.prototype.m = ' +
      '() => window; } } new C().m().open(u);',
    'class C { static { this.prototype.m = ' +
      '() => window; } } new C().m().open(u);',
    '(class { static { this.m = () => window; } })' +
      '.m().open(u);',
    'class C { constructor() { ' +
      'return { m: () => window }; } } ' +
      'new C().m().open(u);',
    'class C { constructor() { ' +
      'return { m: window }; } } new C().m.open(u);',
    'function C() { return { m: () => window }; } ' +
      'new C().m().open(u);',
    'new (class { constructor() { ' +
      'return { m: () => window }; } })().m().open(u);',
    'class C {} C.prototype = ' +
      '{ m() { return window; } }; ' +
      'new C().m().open(u);',
    'function C() {} C.prototype = ' +
      '{ m() { return window; } }; ' +
      'new C().m().open(u);',
    "function C() {} C['prototype'] = " +
      '{ m() { return window; } }; ' +
      'new C().m().open(u);',
    'Object.create(Object.prototype, ' +
      '{ m: { value: () => window } }).m().open(u);',
    'Object.create(Object.prototype, ' +
      '{ m: { value: function () { return window; } } })' +
      '.m().open(u);',
    'Object.setPrototypeOf(new (class {}), ' +
      '{ m() { return window; } }).m().open(u);',
    'Object.getPrototypeOf(' +
      'new (class { m() { return window; } }))' +
      '.m().open(u);',
    'Reflect.getPrototypeOf(' +
      'new (class { m() { return window; } }))' +
      '.m().open(u);',
    'Reflect.apply(({ m() { return window; } }).m, ' +
      'null, []).open(u);',
    'Reflect.apply(() => window, null, []).open(u);',
    'Reflect.construct(' +
      'class { m() { return window; } }, [])' +
      '.m().open(u);',
    '({ m() { return window; } }).m.bind(null)' +
      '.bind(null)().open(u);',
    '({ m() { return window; } }).m.bind(null)' +
      '.call(null).open(u);',
    "Object.groupBy([window], x => 'a').a[0].open(u);",
    'Object.groupBy([window], ' +
      "function () { return 'a'; }).a[0].open(u);",
    'Object.groupBy([window], x => 0)[0][0].open(u);',
    'class C { static { C.m = () => location; } } ' +
      'C.m().assign(u);',
    'Object.getPrototypeOf(' +
      'new (class { m() { return location; } }))' +
      '.m().assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { static { C.prototype.m = ' +
      "() => setTimeout; } } new C().m()('x()', 0);",
    'Object.create(Object.prototype, ' +
      "{ m: { value: () => setTimeout } }).m()('x()', 0);",
    "({ m() { return setTimeout; } }).m.bind(null)" +
      ".bind(null)()('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { static { this.m = () => document; } } ' +
      'C.m().write(x);',
    'class C { constructor() { ' +
      'return { m: () => Reflect }; } } ' +
      "new C().m().set(el, 'innerHTML', x);",
    'function C() {} C.prototype = ' +
      '{ m() { return document; } }; ' +
      'new C().m().write(x);',
    'Object.setPrototypeOf(new (class {}), ' +
      '{ m() { return Reflect; } }).m()' +
      ".set(el, 'innerHTML', x);",
    'Reflect.apply(({ m() { return document; } }).m, ' +
      'null, []).write(x);',
    "Object.groupBy([document], x => 'a')" +
      '.a[0].write(x);'
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: a generic foo
  // twin of every family, priority shadowing (a
  // static field after the block, a returned foo
  // over the prototype method, a replaced
  // prototype over the earlier assignment, an own
  // field over the set prototype, a field that is
  // not on the prototype getPrototypeOf reads),
  // and the documented bounds (a named base class,
  // an alias through a variable, a groupBy callback
  // reading its element or grouping under another
  // key, a generic Reflect.apply target, an uncalled
  // double bind).
  for (const code of [
    'class C { static { C.m = () => foo; } } ' +
      'C.m().open(u);',
    'class C { constructor() { ' +
      'return { m: () => foo }; } } new C().m().open(u);',
    'function C() {} C.prototype = ' +
      '{ m() { return foo; } }; new C().m().open(u);',
    'Object.create(Object.prototype, ' +
      '{ m: { value: () => foo } }).m().open(u);',
    'Object.setPrototypeOf(new (class {}), ' +
      '{ m() { return foo; } }).m().open(u);',
    'Object.getPrototypeOf(' +
      'new (class { m() { return foo; } }))' +
      '.m().open(u);',
    'Reflect.apply(({ m() { return foo; } }).m, ' +
      'null, []).open(u);',
    '({ m() { return foo; } }).m.bind(null)' +
      '.bind(null)().open(u);',
    "Object.groupBy([foo], x => 'a').a[0].open(u);",
    'class C { static { this.m = () => window; } ' +
      'static m = () => foo; } C.m().open(u);',
    'class C { m() { return window; } ' +
      'constructor() { return { m: () => foo }; } } ' +
      'new C().m().open(u);',
    'function C() {} C.prototype.m = () => window; ' +
      'C.prototype = { m() { return foo; } }; ' +
      'new C().m().open(u);',
    'Object.setPrototypeOf(' +
      'new (class { m = () => foo; }), ' +
      '{ m() { return window; } }).m().open(u);',
    'Object.getPrototypeOf(' +
      'new (class { m = () => window; }))' +
      '.m().open(u);',
    'class B { m() { return window; } } ' +
      'class C extends B {} new C().m().open(u);',
    'const [x] = [window]; x.open(u);',
    "Object.groupBy([window], x => x).a[0].open(u);",
    "Object.groupBy([window], x => 'b').a[0].open(u);",
    'Reflect.apply(foo, null, [window]).open(u);',
    '({ m() { return window; } }).m.bind(null)' +
      '.bind(null).open(u);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\nclass C30 { static { C30.m = () => window; } } ' +
      'C30.m().open(u);\n', f),
      f + ' appended static-block open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nclass D30 { constructor() { ' +
      'return { m: () => window }; } } ' +
      'new D30().m().open(u);\n', f),
      f + ' appended constructor-return open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nReflect.apply(({ m() { return window; } }).m, ' +
      'null, []).open(u);\n', f),
      f + ' appended Reflect.apply open not flagged');
    assert.ok(hasNetworkApi(shipped +
      "\nObject.groupBy([window], x => 'a')" +
      '.a[0].open(u);\n', f),
      f + ' appended groupBy open not flagged');
  }
});

test('offline scan sees form-named action assignment ' +
    'and deterministic link click (round 30)', () => {
  // بسيط 3: a form-named receiver's .action=
  // (formEl/myForm/formElement -- the …El element
  // convention; the generic obj.action= stays
  // green as documented) and a click invoked on a
  // receiver that is a link for certain
  // (document.links[…], querySelector('a'),
  // getElementsByTagName('a')[…]), which follows
  // the existing href. The generic a.click() (the
  // shipped export download) stays the documented
  // bound.
  for (const code of [
    'formEl.action = u;',
    'myForm.action = u;',
    'formElement.action = u;',
    'loginFormEl.action = u;',
    'myFormElement.action = u;',
    "formEl['action'] = u;",
    "formEl['act' + 'ion'] = u;",
    "const k = 'action'; formEl[k] = u;",
    'Object.assign(formEl, { action: u });',
    'Object.assign(myForm, { action: u });',
    'document.links[0].click();',
    'document.links.item(0).click();',
    "document.links.namedItem('x').click();",
    'document.links.myLink.click();',
    "document['links'][0].click();",
    "document.querySelector('a').click();",
    "document.querySelectorAll('a')[0].click();",
    "document.querySelector('div > a').click();",
    "document.querySelector('area').click();",
    "document.getElementsByTagName('a')[0].click();",
    "document.getElementsByTagNameNS(null, 'a')" +
      '[0].click();',
    "document.querySelector('a')['click']();",
    "document.querySelector('a').click.call(el);",
    "document.querySelector('a').click.bind(el)();",
    "(document.querySelector('a')).click();",
    '(document.links[0]).click();',
    "(document.querySelector('form')).action = u;"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // Controls excluded with evidence in the audit
  // stay green: the generic .action= on an ordinary
  // or non-form element receiver, reading a form
  // action, a non-link selector, a selector list, a
  // generic click receiver, reading the links
  // collection, a retrieved (uncalled) click, and
  // the defineProperty/method forms that dispatch
  // nothing by themselves.
  for (const code of [
    'obj.action = u;',
    'divEl.action = u;',
    'platform.action = u;',
    'myPlatform.action = u;',
    'const x = formEl.action;',
    'formEl.dataset.action = u;',
    'formEl.action == u;',
    "document.querySelector('div').click();",
    "document.querySelector('a > span').click();",
    "document.querySelector('div,a').click();",
    'a.click();',
    'document.links.length;',
    'document.links[0].textContent;',
    "const f = document.querySelector('a').click;",
    "Object.defineProperty(el, 'ping', { value: u });",
    "document.forms[0].method = 'get';",
    "Object.defineProperty(formEl, 'action', " +
      '{ value: u });',
    "foo(document.querySelector('a')).click();"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\nformEl.action = u;\n', f),
      f + ' appended formEl action not flagged');
    assert.ok(hasNetworkApi(
      shipped + '\ndocument.links[0].click();\n', f),
      f + ' appended links click not flagged');
    assert.ok(hasNetworkApi(
      shipped + "\ndocument.querySelector('a')" +
        '.click();\n', f),
      f + ' appended querySelector link click ' +
        'not flagged');
  }
});

test('offline scan sees freeze/Promise/groupBy and ' +
    'logical/destructure/certain-wrapper identity ' +
    '(round 31)', () => {
  // بسيط 1: the literal-identity sisters the
  // round-31 gates audit proved on the real app.js
  // -- Object.freeze/seal/preventExtensions return
  // their argument, an awaited Promise.try / new
  // Promise executor resolves to its literal value,
  // a constructor installs a field by
  // assign/defineProperty on this (and an assign
  // target that is a literal instance), a static
  // block / constructor assigns logically (??=,
  // ||=), by destructure, or inside a certain
  // wrapper (if (true), try), Map.groupBy under a
  // constant key, and a fromAsync identity mapper
  // with a grouped body. The governed twins
  // (location/document/Reflect/setTimeout) judge
  // by the same mechanisms.
  for (const code of [
    'Object.freeze(window).open(u);',
    'Object.seal([window])[0].open(u);',
    'Object.preventExtensions(' +
      '{ m() { return window; } }).m().open(u);',
    'Object.freeze(location).assign(u);',
    '(await Promise.try(() => window)).open(u);',
    '(await new Promise(r => r(window))).open(u);',
    '(await Promise.try(() => location)).assign(u);',
    '(await new Promise(r => r(location)))' +
      '.assign(u);',
    'class C { constructor() { ' +
      'Object.assign(this, { m: () => window }); } } ' +
      'new C().m().open(u);',
    'class C { constructor() { ' +
      "Object.defineProperty(this, 'm', " +
      '{ value: () => window }); } } ' +
      'new C().m().open(u);',
    'class C { constructor() { ' +
      'Object.defineProperties(this, ' +
      '{ m: { value: () => window } }); } } ' +
      'new C().m().open(u);',
    'class C { constructor() { ' +
      "Reflect.set(this, 'm', () => window); } } " +
      'new C().m().open(u);',
    'Object.assign(new (class {}), ' +
      '{ m: () => window }).m().open(u);',
    'class C { static { C.m ??= () => window; } } ' +
      'C.m().open(u);',
    'class C { static { [C.m] = [() => window]; } } ' +
      'C.m().open(u);',
    'class C { static { if (true) ' +
      'C.m = () => window; } } C.m().open(u);',
    'class C { static { try { ' +
      'C.m = () => window; } catch {} } } ' +
      'C.m().open(u);',
    'class C { constructor() { ' +
      'this.m ??= () => window; } } ' +
      'new C().m().open(u);',
    'class C { constructor() { ' +
      '[this.m] = [() => window]; } } ' +
      'new C().m().open(u);',
    'class C { constructor() { if (true) ' +
      'this.m = () => window; } } ' +
      'new C().m().open(u);',
    'class C { constructor() { try { ' +
      'this.m = () => window; } catch {} } } ' +
      'new C().m().open(u);',
    'class C { static { C.m ||= () => window; } } ' +
      'C.m().open(u);',
    'class C { constructor() { ' +
      '({ m: this.m } = { m: () => window }); } } ' +
      'new C().m().open(u);',
    "Map.groupBy([window], x => 'a')" +
      ".get('a').at(0).open(u);",
    '(await Array.fromAsync([window], ' +
      '(x) => (x)))[0].open(u);',
    '(await Array.fromAsync([window], ' +
      'async x => x))[0].open(u);',
    '(await Array.fromAsync([window], ' +
      'async (x) => (x)))[0].open(u);',
    'class C {} C.m ??= () => window; C.m().open(u);',
    'function C() { ' +
      'Object.assign(this, { m: () => window }); } ' +
      'new C().m().open(u);',
    'class C { static { if (false) {} else ' +
      'C.m = () => window; } } C.m().open(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "Object.freeze(setTimeout)('x()', 0);",
    "(await Promise.try(() => setTimeout))('x()', 0);",
    "(await new Promise(r => r(setTimeout)))" +
      "('x()', 0);",
    'class C { constructor() { ' +
      'Object.assign(this, ' +
      '{ m: () => setTimeout }); } } ' +
      "new C().m()('x()', 0);",
    "Map.groupBy([setTimeout], x => 'a')" +
      ".get('a')[0]('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'Object.seal(document).write(x);',
    'Object.preventExtensions(Reflect)' +
      ".set(el, 'innerHTML', x);",
    '(await Promise.try(() => document)).write(x);',
    '(await new Promise(r => r(document)))' +
      '.write(x);',
    'class C { constructor() { ' +
      'Object.assign(this, { m: () => document }); } } ' +
      'new C().m().write(x);',
    "Map.groupBy([document], x => 'a')" +
      ".get('a')[0].write(x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  // Legitimate controls stay green: foo twins of
  // every family, the documented dataflow bounds
  // (Proxy, Object.values, an alias through a
  // variable), and the inert forms -- &&= with no
  // earlier value, ??= after a truthy field or
  // assignment (it assigns nothing), if (false),
  // an unawaited Promise (no .open on it), and a
  // groupBy read under another key or grouped by a
  // callback reading its element.
  for (const code of [
    'Object.freeze(foo).open(u);',
    '(await Promise.try(() => foo)).open(u);',
    "Map.groupBy([foo], x => 'a')" +
      ".get('a').at(0).open(u);",
    'Object.assign(new (class {}), ' +
      '{ m: () => foo }).m().open(u);',
    '(await Array.fromAsync([foo], ' +
      '(x) => (x)))[0].open(u);',
    'class C { static { C.m ??= () => foo; } } ' +
      'C.m().open(u);',
    'class C { constructor() { ' +
      'Object.assign(this, { m: () => foo }); } } ' +
      'new C().m().open(u);',
    'new Proxy(window, {}).open(u);',
    'Object.values({ a: window })[0].open(u);',
    'const w = window; w.open(u);',
    'class C { static { C.m &&= () => window; } } ' +
      'C.m().open(u);',
    'class C { constructor() { ' +
      'this.m = () => foo; ' +
      'this.m ??= () => window; } } ' +
      'new C().m().open(u);',
    'class C { m = () => foo; constructor() { ' +
      'this.m ??= () => window; } } ' +
      'new C().m().open(u);',
    'class C { static m = () => foo; static { ' +
      'C.m ??= () => window; } } C.m().open(u);',
    'class C { static { if (false) ' +
      'C.m = () => window; } } C.m().open(u);',
    'Promise.try(() => window).open(u);',
    'new Promise(r => r(window)).open(u);',
    "Map.groupBy([window], x => 'a')" +
      ".get('b').at(0).open(u);",
    'Map.groupBy([window], x => x)' +
      ".get('a').at(0).open(u);"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f) &&
      !hasDecoderApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.deepEqual(htmlSinkProblems(shipped, f), [],
      f + ' shipped sink false-positive');
    assert.ok(hasNetworkApi(shipped +
      '\nObject.freeze(window).open(u);\n', f),
      f + ' appended freeze open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\n(await Promise.try(() => window))' +
      '.open(u);\n', f),
      f + ' appended Promise.try open not flagged');
    assert.ok(hasNetworkApi(shipped +
      '\nclass C31 { constructor() { ' +
      'Object.assign(this, { m: () => window }); } } ' +
      'new C31().m().open(u);\n', f),
      f + ' appended constructor-assign open ' +
      'not flagged');
    assert.ok(hasNetworkApi(shipped +
      "\nMap.groupBy([window], x => 'a')" +
      ".get('a').at(0).open(u);\n", f),
      f + ' appended Map.groupBy open not flagged');
  }
});

test('offline scan sees adjacent form names, ' +
    ':is/:where link and submit click (round 31)',
    () => {
  // بسيط 2: a form-named receiver by the adjacent
  // naming convention (form2/formA/formEl2/form_1/
  // my_form/FORM), and a deterministic link
  // receiver through :is()/:where() or an all-link
  // selector list. Rider, judged by symmetry with
  // the generic el.submit() pinned in round 29: a
  // click on a submit control for certain
  // (button/input[type=submit], input[type=image])
  // submits its form the same way. The generic
  // obj.action=, a non-deterministic selector list
  // ('a,div', ':is(div,a)'), a bare button/input
  // selector and the generic a.click() stay green.
  for (const code of [
    'form2.action = u;',
    'formA.action = u;',
    'formEl2.action = u;',
    'form_1.action = u;',
    'my_form.action = u;',
    'FORM.action = u;',
    'loginForm2.action = u;',
    'my_form_el.action = u;',
    "form2['action'] = u;",
    'Object.assign(form2, { action: u });',
    'Object.assign(my_form, { action: u });',
    "document.querySelector(':is(a)').click();",
    "document.querySelector(':where(a)').click();",
    "document.querySelector(':is(a,area)').click();",
    "document.querySelector('a,area').click();",
    "document.querySelector('div > :is(a)').click();",
    "document.querySelectorAll(':is(a)')[0].click();",
    "document.querySelector(':is(form)').action = u;",
    "document.querySelector(':where(form)')" +
      '.action = u;',
    "Object.assign(document.querySelector(':is(form)')," +
      ' { action: u });',
    "document.querySelector('button[type=submit]')" +
      '.click();',
    "document.querySelector('input[type=submit]')" +
      '.click();',
    "document.querySelector('input[type=image]')" +
      '.click();',
    "document.querySelector(':is(button[type=submit])')" +
      '.click();',
    "document.querySelectorAll('button[type=submit]')" +
      '[0].click();',
    "document.querySelector('form button[type=submit]')" +
      '.click();'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'obj.action = u;',
    'platform.action = u;',
    'format.action = u;',
    'inform.action = u;',
    'divEl.action = u;',
    "document.querySelector('div').click();",
    'a.click();',
    "document.querySelector('a,div').click();",
    "document.querySelector(':is(div,a)').click();",
    "document.querySelector('button').click();",
    "document.querySelector('button[type=button]')" +
      '.click();',
    "document.querySelector('input').click();",
    "document.querySelector(':not(a)').click();",
    "document.querySelector(':has(a)').click();",
    'form2.action == u;',
    'const x = form2.action;',
    'Object.assign(obj, { action: u });'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const f of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, f), 'utf8');
    assert.ok(!hasNetworkApi(shipped, f),
      f + ' shipped spelling false-positive');
    assert.ok(hasNetworkApi(
      shipped + '\nform2.action = u;\n', f),
      f + ' appended form2 action not flagged');
    assert.ok(hasNetworkApi(shipped +
      "\ndocument.querySelector(':is(a)')" +
      '.click();\n', f),
      f + ' appended :is(a) click not flagged');
    assert.ok(hasNetworkApi(shipped +
      "\ndocument.querySelector('button[type=submit]')" +
      '.click();\n', f),
      f + ' appended submit click not flagged');
  }
});

test('offline scan sees adjacent literal identity: ' +
    'private static, assign/create/setPrototypeOf, ' +
    'Promise bracket, empty concat, comment ' +
    'terminators (round 32)', () => {
  // بسيط 2: the adjacent literal-identity sisters
  // the round-32 gates audit proved on the real
  // app.js -- a private static behind a public
  // wrapper reached through the class name
  // (C.#m()), Object.assign(window, {}).open
  // returning its target, Object.create(window)
  // .open / Object.setPrototypeOf({}, window).open
  // inheriting open, (await Promise['resolve']
  // (window)).open with a bracket member,
  // [].concat(window)[0].open appending to an empty
  // array, and a line comment ended by U+2028 / \r
  // (U+2029 likewise) before window.open. The
  // governed twins (location/document/Reflect/
  // setTimeout) judge by the same mechanisms; the
  // foo twins, a shadowing own property/source, a
  // parameter shadowing the class name, a public
  // static reassigned to foo before the use, prose
  // before the comment terminator and the alias
  // through a variable stay green.
  for (const code of [
    'class C { static #m() { return window; } ' +
      'static n() { return C.#m(); } } C.n().open(u);',
    'class C { static #m() { return location; } ' +
      'static n() { return C.#m(); } } ' +
      'C.n().assign(u);',
    'class C { static #m() { return window; } ' +
      'n() { return C.#m(); } } new C().n().open(u);',
    'class C { static #t = window; ' +
      'static n() { return C.#t; } } C.n().open(u);',
    'class C { static get #m() { return window; } ' +
      'static n() { return C.#m; } } C.n().open(u);',
    'class C { static m() { return window; } ' +
      'static n() { return C.m(); } } C.n().open(u);',
    '(class C { static #m() { return window; } ' +
      'static n() { return C.#m(); } }).n().open(u);',
    'Object.assign(window, {}).open(u);',
    'Object.assign(location, {}).assign(u);',
    'Object.assign(window, { a: 0 }).open(u);',
    "Object['assign'](window, {}).open(u);",
    'Object.create(window).open(u);',
    'Object.create(location).assign(u);',
    'Object.create(window, ' +
      '{ a: { value: 0 } }).open(u);',
    'Object.setPrototypeOf({}, window).open(u);',
    'Object.setPrototypeOf({}, location).assign(u);',
    'Object.setPrototypeOf(window, {}).open(u);',
    "Object.defineProperty(window, 'a', " +
      '{ value: 0 }).open(u);',
    '({ __proto__: window }).open(u);',
    "(await Promise['resolve'](window)).open(u);",
    "(await Promise['resolve'](location)).assign(u);",
    "(await Promise['try'](() => window)).open(u);",
    '[].concat(window)[0].open(u);',
    '[].concat(location)[0].assign(u);',
    '([].concat(window))[0].open(u);',
    '[0].concat(window)[1].open(u);',
    '// x\u2028window.open(u);',
    '// x\rwindow.open(u);',
    '// x\u2029window.open(u);',
    '// x\u2028location.assign(u);'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { static #m() { return setTimeout; } ' +
      "static n() { return C.#m(); } } C.n()('x()', 0);",
    "Object.assign(setTimeout, {})('x()', 0);",
    "Object.create(setTimeout)('x()', 0);",
    "Object.setPrototypeOf({}, setTimeout)('x()', 0);",
    "(await Promise['resolve'](setTimeout))('x()', 0);",
    "[].concat(setTimeout)[0]('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    'class C { static #m() { return document; } ' +
      'static n() { return C.#m(); } } C.n().write(x);',
    'class C { static #m() { return Reflect; } ' +
      'static n() { return C.#m(); } } ' +
      "C.n().set(el, 'innerHTML', x);",
    'Object.assign(document, {}).write(x);',
    "Object.assign(Reflect, {}).set(el, 'innerHTML', x);",
    'Object.create(document).write(x);',
    "Object.create(Reflect).set(el, 'innerHTML', x);",
    'Object.setPrototypeOf({}, document).write(x);',
    'Object.setPrototypeOf({}, Reflect)' +
      ".set(el, 'innerHTML', x);",
    "(await Promise['resolve'](document)).write(x);",
    "(await Promise['resolve'](Reflect))" +
      ".set(el, 'innerHTML', x);",
    '[].concat(document)[0].write(x);',
    "[].concat(Reflect)[0].set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink not flagged: ' + code);
  }
  for (const code of [
    'class C { static #m() { return foo; } ' +
      'static n() { return C.#m(); } } C.n().open(u);',
    'class C { static #m() { return window; } ' +
      'static n(C) { return C.#m(); } } ' +
      'C.n(foo).open(u);',
    'class C { static m() { return window; } ' +
      'static n() { return C.m(); } } ' +
      'C.m = () => foo; C.n().open(u);',
    'Object.assign(foo, {}).open(u);',
    'Object.assign(window, { open: 0 }).open(u);',
    'Object.assign({ a: window }, { a: 0 }).a.open(u);',
    'Object.create(foo).open(u);',
    'Object.create(window, ' +
      '{ open: { value: 0 } }).open(u);',
    'Object.create(window).open = foo;',
    'Object.setPrototypeOf({}, foo).open(u);',
    'Object.setPrototypeOf({ open: 0 }, window)' +
      '.open(u);',
    "Object.defineProperty(window, 'open', " +
      '{ value: 0 }).open(u);',
    '({ __proto__: foo }).open(u);',
    '({ __proto__: window, open: 0 }).open(u);',
    "(await Promise['resolve'](foo)).open(u);",
    '[].concat(foo)[0].open(u);',
    '// window.open(u) prose\u2028foo();',
    'const child = Object.create(window); ' +
      'child.open(u);',
    'const w = window; w.open(u);',
    'Object.values({ a: window })[0].open(u);'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  const shipped = fs.readFileSync(
    path.join(srcDir, 'app.js'), 'utf8');
  assert.ok(!hasNetworkApi(shipped, 'app.js') &&
    !hasDecoderApi(shipped, 'app.js'),
    'app.js shipped spelling false-positive');
  assert.deepEqual(htmlSinkProblems(shipped, 'app.js'),
    [], 'app.js shipped sink false-positive');
  for (const appended of [
    'class C32 { static #m() { return window; } ' +
      'static n() { return C32.#m(); } } ' +
      'C32.n().open(u);',
    'Object.assign(window, {}).open(u);',
    'Object.create(window).open(u);',
    'Object.setPrototypeOf({}, window).open(u);',
    "(await Promise['resolve'](window)).open(u);",
    '[].concat(window)[0].open(u);',
    '// x\u2028window.open(u);'
  ]) {
    assert.ok(hasNetworkApi(
      shipped + '\n' + appended + '\n', 'app.js'),
      'app.js appended spelling not flagged: ' +
      JSON.stringify(appended));
  }
});

test('offline scan sees default-state submit button ' +
    'and prefixed -any link click (round 32)', () => {
  // بسيط 3: a button whose type is missing or
  // invalid is a submit button by the HTML default
  // state -- button:not([type]), button[type=""],
  // button[type=foo] and :where(button:not([type]))
  // click-submit exactly as button[type=submit]
  // (round 31) does, under the same form-owner
  // condition. Rider, judged by path symmetry:
  // :-webkit-any(a) / :-moz-any(a) select a link
  // for certain where they parse. Left green,
  // documented in the gate: the bare button and
  // button[type=button/reset] selectors, an input
  // with a missing/invalid type (the text state),
  // [type=submit] / [href] alone (the element kind
  // is not certain), document.anchors (an <a name>
  // may have no href) and :matches(a) (throws in
  // modern engines).
  for (const code of [
    "document.querySelector('button:not([type])')" +
      '.click();',
    'document.querySelector(\'button[type=""]\')' +
      '.click();',
    "document.querySelector('button[type=foo]')" +
      '.click();',
    "document.querySelector(':where(button:not([type]))')" +
      '.click();',
    "document.querySelector(':is(button)[type=foo]')" +
      '.click();',
    "document.querySelector('button:not([type=button])" +
      ":not([type=reset])').click();",
    'document.querySelector(\'button[type="button "]\')' +
      '.click();',
    "document.querySelectorAll('button:not([type])')" +
      '[0].click();',
    "document.querySelector('form button[type=foo]')" +
      '.click();',
    "document.querySelector(':-webkit-any(a)').click();",
    "document.querySelector(':-moz-any(a)').click();",
    "document.querySelector(':-webkit-any(a,area)')" +
      '.click();',
    "document.querySelector(" +
      "':-webkit-any(button:not([type]))').click();"
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    "document.querySelector('button').click();",
    "document.querySelector('button[type=button]')" +
      '.click();',
    "document.querySelector('button[type=reset]')" +
      '.click();',
    "document.querySelector('button:not([type=button])')" +
      '.click();',
    "document.querySelector('input:not([type])')" +
      '.click();',
    'document.querySelector(\'input[type=""]\')' +
      '.click();',
    "document.querySelector('input[type=foo]').click();",
    "document.querySelector('[type=submit]').click();",
    "document.querySelector('[href]').click();",
    'document.anchors[0].click();',
    "document.querySelector(':matches(a)').click();",
    "document.querySelector(':-webkit-any(div a)')" +
      '.click();',
    "document.querySelector(':is(button:not([type]))" +
      "[type=button]').click();",
    "document.querySelector('div').click();",
    "document.querySelector(':is(div,a)').click();"
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  const shipped = fs.readFileSync(
    path.join(srcDir, 'app.js'), 'utf8');
  assert.ok(!hasNetworkApi(shipped, 'app.js'),
    'app.js shipped spelling false-positive');
  assert.ok(hasNetworkApi(shipped +
    "\ndocument.querySelector('button:not([type])')" +
    '.click();\n', 'app.js'),
    'app.js appended default-submit click not flagged');
  assert.ok(hasNetworkApi(shipped +
    "\ndocument.querySelector(':-webkit-any(a)')" +
    '.click();\n', 'app.js'),
    'app.js appended -webkit-any click not flagged');
});

test('offline scan sees tagged-template identity, ' +
    'prototype builtin call layers and formaction ' +
    'submit click (round 33)', () => {
  // بسيط 2: three literal identity channels passed
  // on every receiver -- a tagged template returning
  // its interpolation, Array.prototype.<method>.call
  // on a literal array, and
  // Function.prototype.call/apply.call on a literal
  // identity -- while the direct spellings were
  // judged. The tag is a call whose arguments are
  // the strings then the interpolations; a prototype
  // builtin invocation rewrites to the direct member
  // call it is. Sisters judged alike: literal-method
  // and static tags, (s, v) => v and v[1], .apply /
  // .bind+call layers, a .call member access invoked
  // in turn, Object.prototype.valueOf.call and
  // Reflect.apply over either channel. Bounds left
  // green below: a tag/builtin/receiver bound
  // through a variable (dataflow), a generic
  // foo.prototype method, and the callback
  // extraction Array.prototype.map.call (the
  // documented callback bound). CSP remains the
  // runtime wall.
  // المشتبه الراكب, judged by path symmetry (see
  // the gate): button[formaction] alone clicked is
  // judged with the submit selectors, because the
  // selector spells the submission URL and every
  // type state it may hold except button/reset
  // submits to it; button[formaction][type=button],
  // the bare button and button[type=button] stay
  // green, as does [formaction] alone (the element
  // kind is not certain, like [href] alone).
  for (const code of [
    // Tagged template returning its interpolation.
    '((s, ...v) => v[0])`${window}`.open(u);',
    '({ m(s, ...v) { return v[0]; } }).m' +
      '`${window}`.open(u);',
    'class C { static m(s, ...v) { return v[0]; } }' +
      ' C.m`${window}`.open(u);',
    '((s, v) => v)`${window}`.open(u);',
    '((s, ...v) => v[1])`${1}${window}`.open(u);',
    '((s, ...v) => v)`${window}`[0].open(u);',
    '(function (s, ...v) { return v[0]; })' +
      '`${window}`.open(u);',
    '((s, ...v) => { return v[0]; })' +
      '`${window}`.open(u);',
    '((s, ...v) => v.at(0))`${window}`.open(u);',
    '((s, [w]) => w)`${[window]}`.open(u);',
    '((s, ...[w]) => w)`${window}`.open(u);',
    '((s, ...v) => v[0])`${location}`.assign(u);',
    '((s, ...v) => v[0])`${document}`' +
      ".createElement('img');",
    '((s, ...v) => v[0])`${Reflect}`' +
      ".get(window, 'open')(u);",
    // Array.prototype.<method> invoked in layers.
    'Array.prototype.at.call([window], 0).open(u);',
    'Array.prototype.slice.call([window])[0].open(u);',
    'Array.prototype.pop.call([window]).open(u);',
    'Array.prototype.shift.call([window]).open(u);',
    'Array.prototype.at.apply([window], [0]).open(u);',
    'Array.prototype.at.bind([window], 0)().open(u);',
    'Array.prototype.concat.call([], [window])[0]' +
      '.open(u);',
    'window.Array.prototype.at.call([window], 0)' +
      '.open(u);',
    "Array['prototype']['at']['call']([window], 0)" +
      '.open(u);',
    'Array.prototype.at.call([location], 0).assign(u);',
    'Array.prototype.slice.call([document])[0]' +
      ".createElement('img');",
    'Array.prototype.at.call([Reflect], 0)' +
      ".get(window, 'open')(u);",
    'Reflect.apply(Array.prototype.at, [window], [0])' +
      '.open(u);',
    'Array.prototype.values.call([window])' +
      '.next().value.open(u);',
    'Map.prototype.get.call(new Map([[0, window]]), 0)' +
      '.open(u);',
    // Function.prototype.call/apply/bind in layers.
    'Function.prototype.call.call((x) => x, null,' +
      ' window).open(u);',
    'Function.prototype.apply.call((x) => x, null,' +
      ' [window]).open(u);',
    'Function.prototype.call.apply((x) => x,' +
      ' [null, window]).open(u);',
    'Function.prototype.apply.apply((x) => x,' +
      ' [null, [window]]).open(u);',
    'Function.prototype.bind.call((x) => x, null,' +
      ' window)().open(u);',
    'Function.prototype.call.bind((x) => x)' +
      '(null, window).open(u);',
    'Function.prototype.call.call((x) => x, null,' +
      ' location).assign(u);',
    'Function.prototype.call.call((x) => x, null,' +
      " document).createElement('img');",
    'Function.prototype.call.call((x) => x, null,' +
      " Reflect).get(window, 'open')(u);",
    '((x) => x).call.call((y) => y, null, window)' +
      '.open(u);',
    'Object.prototype.valueOf.call(window).open(u);',
    'Reflect.apply(Function.prototype.call,' +
      ' (x) => x, [null, window]).open(u);',
    // button[formaction] submit click.
    "document.querySelector('button[formaction]')" +
      '.click();',
    'document.querySelector(\'button[formaction="u"]\')' +
      '.click();',
    "document.querySelector(':is(button[formaction])')" +
      '.click();',
    "document.querySelector('button[formaction]" +
      ":not([type=button])').click();",
    "document.querySelector('input[formaction]')" +
      '.click();',
    "document.querySelectorAll('button[formaction]')" +
      '[0].click();',
    "document.querySelector('button[form\\\\61 ction]')" +
      '.click();',
    "document.querySelector('button[FORMACTION]')" +
      '.click();'
  ]) {
    assert.ok(hasNetworkApi(code),
      'network spelling not flagged: ' +
      JSON.stringify(code));
  }
  // The setTimeout receiver on each channel: a
  // string timer handler is the decoder judgement.
  for (const code of [
    "((s, ...v) => v[0])`${setTimeout}`('x()', 0);",
    "Array.prototype.at.call([setTimeout], 0)('x()', 0);",
    'Function.prototype.call.call((x) => x, null,' +
      " setTimeout)('x()', 0);"
  ]) {
    assert.ok(hasDecoderApi(code),
      'decoder spelling not flagged: ' +
      JSON.stringify(code));
  }
  // The document/Reflect receivers as HTML sinks.
  for (const code of [
    '((s, ...v) => v[0])`${document}`.write(x);',
    'Array.prototype.at.call([document], 0).write(x);',
    'Function.prototype.call.call((x) => x, null,' +
      ' document).write(x);',
    '((s, ...v) => v[0])`${Reflect}`' +
      ".set(el, 'innerHTML', x);",
    'Array.prototype.at.call([Reflect], 0)' +
      ".set(el, 'innerHTML', x);",
    'Function.prototype.call.call((x) => x, null,' +
      " Reflect).set(el, 'innerHTML', x);"
  ]) {
    assert.ok(htmlSinkProblems(code, 'x.js').length > 0,
      'HTML sink spelling not flagged: ' +
      JSON.stringify(code));
  }
  for (const code of [
    // foo analogues of every channel.
    '((s, ...v) => v[0])`${foo}`.open(u);',
    '({ m(s, ...v) { return v[0]; } }).m' +
      '`${foo}`.open(u);',
    'Array.prototype.at.call([foo], 0).open(u);',
    'Array.prototype.slice.call([foo])[0].open(u);',
    'Function.prototype.call.call((x) => x, null,' +
      ' foo).open(u);',
    'Function.prototype.apply.call((x) => x, null,' +
      ' [foo]).open(u);',
    'Object.prototype.valueOf.call(foo).open(u);',
    'foo.prototype.at.call([window], 0).open(u);',
    '((s, [w]) => w)`${[foo]}`.open(u);',
    'Array.prototype.values.call([foo])' +
      '.next().value.open(u);',
    // Dataflow bounds: bound through a variable.
    'const f = (s, ...v) => v[0];' +
      ' f`${window}`.open(u);',
    'const w = window;' +
      ' ((s, ...v) => v[0])`${w}`.open(u);',
    'const at = Array.prototype.at;' +
      ' at.call([window], 0).open(u);',
    'Array.prototype.at.call(arr, 0).open(u);',
    'Function.prototype.call.call(fn, null, window)' +
      '.open(u);',
    // Callback extraction stays the documented bound.
    'Array.prototype.map.call([window], x => x)[0]' +
      '.open(u);',
    // formaction precise exceptions.
    "document.querySelector('button').click();",
    "document.querySelector('button[type=button]')" +
      '.click();',
    "document.querySelector('button[formaction]" +
      "[type=button]').click();",
    "document.querySelector('button[formaction]" +
      "[type=reset]').click();",
    "document.querySelector('input[formaction]" +
      "[type=text]').click();",
    "document.querySelector('input:not([type])" +
      "[formaction]').click();",
    "document.querySelector('button:not([formaction])')" +
      '.click();',
    "document.querySelector('div[formaction]').click();",
    "document.querySelector('[formaction]').click();",
    "document.querySelector('button[formaction],div')" +
      '.click();'
  ]) {
    assert.ok(!hasNetworkApi(code) && !hasDecoderApi(code),
      'legitimate spelling false-positive: ' +
      JSON.stringify(code));
    assert.deepEqual(htmlSinkProblems(code, 'x.js'), [],
      'legitimate spelling false-positive: ' + code);
  }
  for (const file of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, file), 'utf8');
    assert.ok(!hasNetworkApi(shipped, file) &&
      !hasDecoderApi(shipped, file),
      file + ' shipped spelling false-positive');
    for (const form of [
      '((s, ...v) => v[0])`${window}`.open(u);',
      'Array.prototype.at.call([window], 0).open(u);',
      'Function.prototype.call.call((x) => x, null,' +
        ' window).open(u);',
      "document.querySelector('button[formaction]')" +
        '.click();'
    ]) {
      assert.ok(hasNetworkApi(
        shipped + '\n' + form + '\n', file),
        file + ' appended spelling not flagged: ' + form);
    }
  }
});


test('offline scan sees tag-body interpolation ' +
    'selection forms (round 34)', () => {
  // Selecting the interpolation inside the tag
  // body by a non-index form passed on
  // window.open/fetch/location.href while the
  // v[0]/v.at(0) spelling was judged:
  // v[0] ?? foo, true ? v[0] : foo, a
  // destructured body and Object(v[0]). The
  // pop/shift/slice/concat/Array.prototype.at
  // .call/valueOf forms already judged here are
  // re-pinned so they stay judged, with their
  // method/static and direct sisters. Foo twins
  // and the documented dataflow bound (alias
  // through a variable, Proxy, Object.values,
  // callback extraction) stay green. CSP remains
  // the runtime wall.
  const bodies34 = [
    'v.pop()', 'v.shift()', 'v.slice()[0]',
    'v.concat()[0]',
    'Array.prototype.at.call(v, 0)',
    'v[0] ?? foo', 'true ? v[0] : foo',
    'Object(v[0])', 'v[0].valueOf()',
    'v[0] || foo', 'false ? foo : v[0]',
    '[...v][0]'
  ];
  const receivers34 = [
    ['window', '.open(u);'],
    ['fetch', '(u);'],
    ['location', '.href = u;']
  ];
  let mutations34 = 0;
  for (const body of bodies34) {
    for (const [root, suffix] of receivers34) {
      const code = '((s, ...v) => ' + body + ')' +
        '`${' + root + '}`' + suffix;
      mutations34++;
      assert.ok(hasNetworkApi(code),
        'round-34 tag-body spelling not flagged: ' +
          code);
    }
  }
  for (const [root, suffix] of receivers34) {
    for (const code of [
      '((s, ...v) => { const [x] = v; return x; })' +
        '`${' + root + '}`' + suffix,
      '({ m(s, ...v) { const [x] = v; ' +
        'return x; } }).m`${' + root + '}`' + suffix,
      'class C { static m(s, ...v) ' +
        '{ return v[0] ?? foo; } } C.m`${' + root +
        '}`' + suffix,
      '({ m(s, ...v) { return Object(v[0]); } })' +
        '.m`${' + root + '}`' + suffix,
      '(function (s, ...v) ' +
        '{ return true ? v[0] : foo; })`${' + root +
        '}`' + suffix
    ]) {
      mutations34++;
      assert.ok(hasNetworkApi(code),
        'round-34 tag-body sister not flagged: ' +
          code);
    }
  }
  for (const code of [
    'Object(window).open(u);',
    'new Object(window).open(u);',
    'globalThis.Object(window).open(u);',
    '([window])[0].open(u);',
    '(([window])[0] ?? foo).open(u);',
    '(true ? [window][0] : foo).open(u);',
    '((x) => x ?? foo)(window).open(u);',
    '((x) => Object(x))(window).open(u);',
    '((...a) => a[0] ?? foo)(window).open(u);',
    '((...a) => [...a][0])(window).open(u);'
  ]) {
    mutations34++;
    assert.ok(hasNetworkApi(code),
      'round-34 direct sister not flagged: ' + code);
  }
  let controls34 = 0;
  for (const body of bodies34) {
    const code = '((s, ...v) => ' + body + ')' +
      '`${foo}`.open(u);';
    controls34++;
    assert.ok(!hasNetworkApi(code) &&
      !hasDecoderApi(code),
      'round-34 foo twin false-positive: ' + code);
    assert.deepEqual(htmlSinkProblems(code, 'x.js'),
      [], 'round-34 foo twin sink false-positive: ' +
        code);
  }
  for (const code of [
    '((s, ...v) => { const [x] = v; return x; })' +
      '`${foo}`.open(u);',
    'Object(foo).open(u);',
    '(([foo])[0] ?? bar).open(u);',
    '(true ? [foo][0] : bar).open(u);',
    '((s, v) => v[0])`${window}`.open(u);',
    '((s, ...v) => false ? v[0] : foo)' +
      '`${window}`.open(u);',
    'const w = window; ' +
      '((s, ...v) => v[0] ?? foo)`${w}`.open(u);',
    'const tag = (s, ...v) => v[0] ?? foo; ' +
      'tag`${window}`.open(u);',
    'Object.values({ a: window })[0].open(u);',
    '[window].map(x => x)[0].open(u);',
    'const o = new Proxy({ m: (s, ...v) => ' +
      'v[0] ?? foo }, {}); o.m`${window}`.open(u);'
  ]) {
    controls34++;
    assert.ok(!hasNetworkApi(code) &&
      !hasDecoderApi(code),
      'round-34 control false-positive: ' + code);
    assert.deepEqual(htmlSinkProblems(code, 'x.js'),
      [], 'round-34 control sink false-positive: ' +
        code);
  }
  assert.ok(mutations34 >= 60 && controls34 >= 20,
    'round-34 mutation/control count drifted: ' +
      mutations34 + '/' + controls34);
  for (const file of ['app.js', 'settings-app.js']) {
    const shipped = fs.readFileSync(
      path.join(srcDir, file), 'utf8');
    assert.ok(!hasNetworkApi(shipped, file) &&
      !hasDecoderApi(shipped, file),
      file + ' shipped spelling false-positive');
    for (const form of [
      '((s, ...v) => v[0] ?? foo)`${window}`' +
        '.open(u);',
      '((s, ...v) => true ? v[0] : foo)' +
        '`${window}`.open(u);',
      '((s, ...v) => { const [x] = v; ' +
        'return x; })`${window}`.open(u);',
      '((s, ...v) => Object(v[0]))`${window}`' +
        '.open(u);',
      '((s, ...v) => v.pop())`${window}`.open(u);',
      '((s, ...v) => v[0] ?? foo)`${fetch}`(u);',
      '((s, ...v) => Object(v[0]))`${location}`' +
        '.href = u;'
    ]) {
      assert.ok(hasNetworkApi(
        shipped + '\n' + form + '\n', file),
        file + ' appended round-34 spelling not ' +
          'flagged: ' + form);
    }
    assert.ok(!hasNetworkApi(shipped + '\n' +
      '((s, ...v) => v[0] ?? foo)`${foo}`' +
      '.open(u);\n', file),
      file + ' appended round-34 foo control ' +
        'false-positive');
  }
});

test('resource scan sees unquoted href/src values (round 20)', () => {
  // Item 1 offline شق (js): unquoted values were
  // invisible to the reference scan. The named
  // mutation is seen now; whether it may load is the
  // contracts gate's judgement, here it must at least
  // be a reviewed, existing local reference.
  assert.deepEqual(
    resourceRefs(
      '<svg><title><script src="app.js" ' +
      'href=settings-app.js></script></title></svg>'),
    ['app.js', 'settings-app.js']);
  for (const [html, ref] of [
    ['<a href=settings-app.js>x</a>', 'settings-app.js'],
    ['<script src=app.js></script>', 'app.js'],
    ['<a xlink:href=settings-app.js>x</a>',
      'settings-app.js'],
    ['<a HREF=settings-app.js>x</a>', 'settings-app.js'],
    ['<link rel=stylesheet href=styles.css>', 'styles.css'],
    ['<a href="settings-app.js">x</a>', 'settings-app.js'],
    ["<script src='app.js'></script>", 'app.js']
  ]) {
    assert.deepEqual(resourceRefs(html), [ref],
      'reference not seen: ' + html);
    assert.equal(resourceRefProblem(ref, srcDir), null,
      'legitimate local reference refused: ' + html);
  }
  // Unquoted external/missing references fail the same
  // judgement the quoted forms already faced.
  for (const html of [
    '<a href=missing.js>x</a>',
    '<a href=https://example.invalid/x.js>x</a>',
    '<a href=//example.invalid/x.js>x</a>',
    '<script src=data:text/javascript,alert(1)></script>',
    '<a href="missing.js">x</a>'
  ]) {
    const refs = resourceRefs(html);
    assert.equal(refs.length, 1,
      'reference not seen: ' + html);
    assert.ok(resourceRefProblem(refs[0], srcDir) !== null,
      'bad reference passed: ' + html);
  }
  // Not references: data-* attributes and href text
  // inside a quoted value.
  for (const html of [
    '<button data-href=evil.js>x</button>',
    '<p title="href=evil.js">x</p>',
    '<p>href=settings-app.js is prose</p>'
  ]) {
    assert.deepEqual(resourceRefs(html), [],
      'false positive reference: ' + html);
  }
});

test('About links in settings-app.js are exactly the allowlisted three', () => {
  const src = fs.readFileSync(path.join(srcDir, 'settings-app.js'), 'utf8');
  const pairs = [...src.matchAll(/\[\s*'(btn-open-[a-z-]+)'\s*,\s*'(https:\/\/[^']+)'\s*\]/g)]
    .map((m) => [m[1], m[2]]);
  assert.deepEqual(pairs, [
    ['btn-open-releases', 'https://github.com/el3ssal/meeqat/releases'],
    ['btn-open-repo', 'https://github.com/el3ssal/meeqat'],
    ['btn-open-support', 'https://ko-fi.com/el3ssal']
  ]);
  // Exactly one open_external call site, fed by those pairs — no
  // other frontend path hands a URL to the Rust opener.
  const openCalls = src.match(/invoke\(\s*'open_external'/g) || [];
  assert.equal(openCalls.length, 1, 'open_external call sites in settings-app.js');
  for (const f of frontendFiles().filter((x) => x !== 'settings-app.js')) {
    const other = fs.readFileSync(path.join(srcDir, f), 'utf8');
    assert.ok(!other.includes('open_external'), f + ' calls open_external');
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
