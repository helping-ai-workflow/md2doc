'use strict';
// v3.28.0: three pieces of spec syntax, installed on marked's shared
// registry once at require time, the way lib/task-items.js installs its list
// rule. Both readers of the source require this file, the renderer
// (lib/md2doc.js) and the editor's block map (lib/editor/blockmap.js), so the
// two see the same top-level tokens and the edit page's block ids stay in
// step with the render walk.
//
//   front matter  a `---` … `---` block at byte 0 of the file whose lines are
//                 simple `key: value` pairs. One `frontMatter` token; the
//                 reader shows it as the document's 「文件資訊」 <dl>.
//   footnotes     `[^id]` (a `footnoteRef` inline token, only when a
//                 definition with that id exists) and `[^id]: text` (a
//                 `footnoteDef` block token, its indented lines with it).
//   callouts      a blockquote whose first line is `[!NOTE]`, `[!TIP]`,
//                 `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`: the token
//                 gets `callout: '<kind>'` and loses that line.
//
// Nothing here renders HTML for a document: the renderers are in
// lib/md2doc.js, which knows the page (reader or edit). The token renderers
// installed below are the fallbacks for any other marked.parse() in the
// process (they write what the source would have rendered as before).
const { marked } = require('marked');

// ── front matter ─────────────────────────────────────────────────────────
// Labels for the four keys a spec carries; every other key is shown as written.
const FRONT_MATTER_LABELS = { version: '版本', author: '作者', status: '狀態', date: '日期' };

// A plain `key: value` line. The key is a word (letters, digits, `_`, `-`,
// `.`, spaces inside), the colon is followed by a space or the line's end.
const FM_KEY_LINE = /^([A-Za-z_\u00c0-\uffff][\w .\-\u00c0-\uffff]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;
const FM_OPEN = /^---[ \t]*\n/;
const FM_CLOSE = /^(?:---|\.\.\.)[ \t]*$/;

function unquote(v) {
  if (v.length >= 2 && v[0] === '"' && v[v.length - 1] === '"') {
    return v.slice(1, -1).replace(/\\(["\\nt])/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
  }
  if (v.length >= 2 && v[0] === "'" && v[v.length - 1] === "'") return v.slice(1, -1).replace(/''/g, "'");
  return v;
}

// The front matter at the start of `md`, or null. `md` may use CRLF.
// Returns { raw, lineCount, entries: [{ key, label, value, nested }], title }:
// `raw` the block's exact text (closing line and its newline included),
// `lineCount` the lines it takes, `entries` in file order without `title`,
// `title` the `title` key's value or null. A key with no value on its line
// followed by indented or `- ` lines (a nested structure) keeps those lines
// verbatim as its value with `nested: true`; nothing is parsed out of them.
// A block whose first content line is not `key: value`, or that has a line
// that is neither `key: value`, indented, `- …`, `#` comment nor blank, is
// not front matter (an hr and a paragraph, as before).
function parseFrontMatter(md) {
  const text = String(md).replace(/\r\n?/g, '\n');
  if (!FM_OPEN.test(text)) return null;
  const lines = text.split('\n');
  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (FM_CLOSE.test(lines[i])) { close = i; break; }
  }
  if (close < 2) return null;
  const body = lines.slice(1, close);
  const entries = [];
  let title = null;
  let sawKey = false;
  let last = null;
  for (const line of body) {
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/^[ \t]/.test(line) || /^-( |$)/.test(line)) {
      if (!last) return null;
      last.nestedLines.push(line);
      continue;
    }
    const m = FM_KEY_LINE.exec(line);
    if (!m) return null;
    sawKey = true;
    last = { key: m[1], rawValue: m[2] || '', nestedLines: [] };
    entries.push(last);
  }
  if (!sawKey) return null;
  const out = [];
  for (const e of entries) {
    const nested = e.nestedLines.length > 0;
    const value = nested
      ? [e.rawValue].concat(e.nestedLines).filter((l, i) => i > 0 || l !== '').join('\n')
      : unquote(e.rawValue);
    if (e.key.toLowerCase() === 'title' && !nested) { if (title === null) title = value; continue; }
    const label = FRONT_MATTER_LABELS[e.key.toLowerCase()] || e.key;
    out.push({ key: e.key, label, value, nested });
  }
  // The raw block in the ORIGINAL text (CRLF kept): count its lines there.
  let end = 0;
  for (let i = 0; i <= close; i++) {
    const nl = String(md).indexOf('\n', end);
    end = nl < 0 ? String(md).length : nl + 1;
  }
  return { raw: String(md).slice(0, end), lineCount: close + 1, entries: out, title };
}

// ── footnotes ────────────────────────────────────────────────────────────
// A definition: `[^id]: text` at a block start (up to three spaces in), then
// every following line that is indented, and the blank lines between such
// lines. A label is any run without spaces, brackets or `^`.
const FN_DEF = /^ {0,3}\[\^([^\]\s^]+)\]:[ \t]?([^\n]*)(?:\n|$)/;
const FN_REF = /^\[\^([^\]\s^]+)\]/;

// v3.30.0 (perf): where the first definition line of `src` starts, or -1.
// The same answer as `src.search(/(?:^|\n) {0,3}\[\^[^\]\s^]+\]:/)` moved past
// its newline (a unit row compares the two over a corpus), found by indexOf on
// the literal `[^` instead: marked asks it at every paragraph with the rest of
// the document, and the regex's leading alternation scanned that rest character
// by character, about 30 ms a render on a spec-sized document.
const FN_DEF_TAIL = /\[\^[^\]\s^]+\]:/y;
function footnoteDefLineStart(src) {
  for (let k = src.indexOf('[^'); k >= 0; k = src.indexOf('[^', k + 1)) {
    let j = k;
    while (j > 0 && k - j < 3 && src.charCodeAt(j - 1) === 32) j--;
    if (j !== 0 && src.charCodeAt(j - 1) !== 10) continue;
    FN_DEF_TAIL.lastIndex = k;
    if (FN_DEF_TAIL.test(src)) return j;
  }
  return -1;
}

function footnoteDefToken(lexer, src) {
  const m = FN_DEF.exec(src);
  if (!m) return undefined;
  let raw = m[0];
  const textLines = [m[2]];
  let rest = src.slice(raw.length);
  for (;;) {
    const blank = /^(?:[ \t]*\n)+/.exec(rest);
    const after = blank ? rest.slice(blank[0].length) : rest;
    const line = /^([ \t]+)(\S[^\n]*)(?:\n|$)/.exec(after);
    if (!line) break;
    if (blank) { raw += blank[0]; textLines.push(''); }
    raw += line[0];
    textLines.push(line[2]);
    rest = after.slice(line[0].length);
  }
  const text = textLines.join('\n').replace(/\n+$/, '');
  return { type: 'footnoteDef', raw, label: m[1], text, tokens: lexer.inlineTokens(text) };
}

// The definitions a lexer has seen, kept on its top-level token list (the
// same object marked keeps `links` on), so an inline reference can ask
// whether its id is defined. Inline lexing runs after all block lexing, so a
// reference above its definition sees it.
function defsOf(lexer) {
  const toks = lexer.tokens;
  if (!toks.md2docFootnotes) toks.md2docFootnotes = new Set();
  return toks.md2docFootnotes;
}

// Per-render numbering, set by lib/md2doc.js around its synchronous parse
// (beginFootnotes / endFootnotes). Null at every other time: a reference then
// renders as its own text, as it did before this file existed.
let fnRender = null;
function beginFootnotes(opts) {
  fnRender = { editMode: !!(opts && opts.editMode), order: [], number: new Map(), refCount: new Map(), defs: new Map() };
  // The edit page draws each definition where it stands, with its number, so
  // the numbers are known before anything renders: the references in the
  // order the reader meets them (definitions' own text after the body).
  if (opts && opts.tokens) {
    const defs = [];
    walkRefs(opts.tokens, defs);
    defs.forEach((d) => walkRefs(d.tokens || [], null));
  }
  return fnRender;
}
function walkRefs(tokens, defs) {
  for (const t of tokens || []) {
    if (!t) continue;
    if (t.type === 'footnoteRef') { footnoteNumber(t.label); continue; }
    if (t.type === 'footnoteDef' && defs) { defs.push(t); continue; }
    if (t.tokens) walkRefs(t.tokens, defs);
    if (t.items) walkRefs(t.items, defs);
    if (t.header) t.header.forEach((c) => walkRefs(c.tokens, defs));
    if (t.rows) t.rows.forEach((r) => r.forEach((c) => walkRefs(c.tokens, defs)));
  }
}
// The number a definition shows on the edit page (null: never referenced).
function footnoteNumberOf(label) {
  return fnRender && fnRender.number.has(label) ? fnRender.number.get(label) : null;
}
function endFootnotes() { const s = fnRender; fnRender = null; return s; }
function footnoteNumber(label) {
  const s = fnRender;
  if (!s.number.has(label)) { s.order.push(label); s.number.set(label, s.order.length); }
  return s.number.get(label);
}

function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ── callouts ─────────────────────────────────────────────────────────────
const CALLOUT_KINDS = ['note', 'tip', 'important', 'warning', 'caution'];
const CALLOUT_LABELS = { note: '備註', tip: '提示', important: '重要', warning: '警告', caution: '注意' };
const CALLOUT_MARK = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i;

// ── install ──────────────────────────────────────────────────────────────
// The front matter tokenizer must only ever fire at byte 0 of the whole
// document, never at the start of a blockquote's or list item's content
// (those are lexed by the same lexer). marked hands a tokenizer the
// remaining source and no position, so lex() records the document it was
// given and the tokenizer compares: equal only at the very first block.
const LexerProto = marked.Lexer.prototype;
if (!LexerProto.md2docSpecSyntax) {
  const baseLex = LexerProto.lex;
  LexerProto.lex = function (src) {
    this.md2docDoc = String(src).replace(/\r\n|\r/g, '\n');
    return baseLex.call(this, src);
  };
  LexerProto.md2docSpecSyntax = true;

  const baseBlockquote = marked.Tokenizer.prototype.blockquote;
  marked.use({
    extensions: [
      {
        name: 'frontMatter',
        level: 'block',
        tokenizer(src) {
          if (src.charCodeAt(0) !== 45 /* - */ || src !== this.lexer.md2docDoc) return undefined;
          const fm = parseFrontMatter(src);
          if (!fm) return undefined;
          return { type: 'frontMatter', raw: fm.raw, frontMatter: fm };
        },
        // Fallback only (lib/md2doc.js renders it itself): no output.
        renderer() { return ''; },
      },
      {
        name: 'footnoteDef',
        level: 'block',
        // A definition ends the paragraph above it (marked cuts the
        // paragraph at the index start() names). Only a real definition
        // line counts, so a line that merely begins with a reference does
        // not split its paragraph.
        start(src) {
          const i = footnoteDefLineStart(src);
          return i < 0 ? undefined : i;
        },
        tokenizer(src) {
          const tok = footnoteDefToken(this.lexer, src);
          if (tok) defsOf(this.lexer).add(tok.label);
          return tok;
        },
        renderer(token) {
          // The reader collects definitions and draws them at the end; the
          // edit page draws them in place (lib/md2doc.js). Elsewhere: nothing.
          if (fnRender) fnRender.defs.set(token.label, token);
          return '';
        },
      },
      {
        name: 'footnoteRef',
        level: 'inline',
        // No start(): marked's inline text rule already stops before every `[`.
        tokenizer(src) {
          const m = FN_REF.exec(src);
          if (!m) return undefined;
          const defs = this.lexer.tokens && this.lexer.tokens.md2docFootnotes;
          if (!defs || !defs.has(m[1])) return undefined;
          return { type: 'footnoteRef', raw: m[0], label: m[1], text: '' };
        },
        renderer(token) {
          if (!fnRender) return escAttr(token.raw);
          const n = footnoteNumber(token.label);
          const seen = (fnRender.refCount.get(token.label) || 0) + 1;
          fnRender.refCount.set(token.label, seen);
          const id = 'fnref-' + n + (seen > 1 ? '-' + seen : '');
          // The edit page writes the reference back from data-md2doc-fn
          // (lib/editor/inline-md.js); contenteditable=false keeps the caret
          // out of the number, so it is typed around and deleted whole.
          const editAttrs = fnRender.editMode
            ? ' data-md2doc-fn="' + escAttr(token.label) + '" contenteditable="false"'
            : '';
          return '<sup class="fn" id="' + id + '"' + editAttrs + '><a href="#fn-' + n + '">[' + n + ']</a></sup>';
        },
      },
    ],
    tokenizer: {
      blockquote(src) {
        const tok = baseBlockquote.call(this, src);
        if (!tok) return tok;
        const m = CALLOUT_MARK.exec(tok.text);
        if (!m) return tok;
        tok.callout = m[1].toLowerCase();
        const rest = tok.text.slice(m[0].length);
        tok.tokens = [];
        const top = this.lexer.state.top;
        this.lexer.state.top = true;
        this.lexer.blockTokens(rest, tok.tokens, true);
        this.lexer.state.top = top;
        return tok;
      },
    },
  });
}

module.exports = {
  parseFrontMatter, FRONT_MATTER_LABELS,
  beginFootnotes, endFootnotes, footnoteNumberOf,
  CALLOUT_KINDS, CALLOUT_LABELS, footnoteDefLineStart,
};
