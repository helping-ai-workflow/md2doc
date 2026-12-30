'use strict';
/* UMD, same shape as block-catalog.js: `require`-able in node for the unit
   tests (test/find-md.test.js), and injected into the editor page as
   `window.md2docFindMd` (lib/editor/server.js). Interpolated raw into a
   <script> tag, so it must never contain a closing script tag.

   v3.27.0 (5): the pure core of the edit page's 尋找與取代. No DOM and no
   editor state. For one block's Markdown source it builds the text a reader
   sees (`visibleText`) together with a map from each visible character back to
   its offset in the source (-1 where the character has no single source
   character of its own: an HTML entity, a separator between table cells).
   Matching runs on that text (`findAll`), so 「tx_ready」 finds the word inside
   `tx_ready`, **tx_ready** or [tx_ready](…) but never the backticks, the
   asterisks or the link's URL. A replacement (`replaceMatches`) writes into
   the source only where every character of the match maps to consecutive
   source characters: a match that would straddle a syntax marker (the 「a*b」
   of 「a*b*」), an escape or an entity is left alone and counted as skipped.

   What is searched, by block kind (see `kindOf`):
     heading / paragraph / li / blockquote / table — the inline text, markers
       stripped (images, raw HTML tags, inline math and hard breaks are not
       text a reader can select, so they are not searched);
     code — the body lines of a fenced or indented code block, verbatim;
     diagram — the source of a Mermaid / Graphviz / WaveDrom / math block. Its
       drawing is not text, so the client marks the whole block for each
       match, and a replacement edits the source like any other;
     none — a rule or a raw HTML block: not searched. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('marked').marked);
  else root.md2docFindMd = factory(root.marked);
})(typeof self !== 'undefined' ? self : this, function (marked) {

const DIAGRAM_LANGS = { mermaid: 1, dot: 1, graphviz: 1, wavedrom: 1, math: 1, latex: 1, katex: 1 };
const FENCE_RE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

// kindOf(blockType, src): which of the kinds above a block is. `blockType` is
// the block map's type (marked's token type, or 'li').
function kindOf(blockType, src) {
  const first = String(src).split('\n')[0];
  if (blockType === 'code') {
    const m = FENCE_RE.exec(first);
    if (m) {
      const lang = m[3].trim().split(/\s+/)[0].toLowerCase();
      return DIAGRAM_LANGS[lang] ? 'diagram' : 'code';
    }
    return 'code';
  }
  if (/^ {0,3}\$\$/.test(first)) return 'diagram';
  if (blockType === 'heading' || blockType === 'paragraph' || blockType === 'li' ||
      blockType === 'blockquote' || blockType === 'table' || blockType === 'text') return blockType === 'text' ? 'paragraph' : blockType;
  return 'none';
}

// ── building the visible text ──────────────────────────────────────────────
// `pictures`: where each picture of the source ends (nothing of it is text).
function Builder() { this.text = ''; this.map = []; this.pictures = []; }
Builder.prototype.push = function (ch, at) { this.text += ch; this.map.push(at); };
// A break between two pieces of a block (table cells): a match never spans it.
Builder.prototype.brk = function () {
  if (this.text.length && this.text.charAt(this.text.length - 1) !== '\n') this.push('\n', -1);
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
function decodeEntity(name) {
  if (Object.prototype.hasOwnProperty.call(ENTITIES, name)) return ENTITIES[name];
  let m = /^#(\d+)$/.exec(name);
  if (m) return String.fromCodePoint(Number(m[1]));
  m = /^#[xX]([0-9a-fA-F]+)$/.exec(name);
  if (m) return String.fromCodePoint(parseInt(m[1], 16));
  return null;
}

// Plain text as marked hands it over (`raw` === what the source holds there):
// one visible character per source character, except an entity (its decoded
// character, unmapped) and inline math `$…$` (drawn by KaTeX, not text).
function pushPlain(b, raw, at) {
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charAt(i);
    if (c === '&') {
      const m = /^&(#?[0-9a-zA-Z]+);/.exec(raw.slice(i));
      const dec = m ? decodeEntity(m[1]) : null;
      if (dec !== null) {
        for (let k = 0; k < dec.length; k++) b.push(dec.charAt(k), -1);
        i += m[0].length - 1;
        continue;
      }
    }
    if (c === '$' && raw.charAt(i + 1) !== '$') {
      const close = raw.indexOf('$', i + 1);
      if (close > i + 1 && raw.slice(i + 1, close).indexOf('\n') === -1 &&
          raw.charAt(i + 1) !== ' ' && raw.charAt(close - 1) !== ' ') { i = close; continue; }
    }
    b.push(c, at + i);
  }
}

function walkInline(b, tokens, src, base, from) {
  let cursor = from;
  for (const t of tokens || []) {
    const raw = typeof t.raw === 'string' ? t.raw : '';
    let at = raw ? src.indexOf(raw, cursor) : -1;
    if (at < 0) at = cursor;
    switch (t.type) {
      case 'text':
        if (t.tokens && t.tokens.length) walkInline(b, t.tokens, src, base, at);
        else pushPlain(b, raw, base + at);
        break;
      case 'escape':
        b.push(t.text, base + at + 1);
        break;
      case 'codespan': {
        const i = raw.indexOf(t.text, 1);
        if (i < 0) { for (const c of t.text) b.push(c, -1); break; }
        for (let k = 0; k < t.text.length; k++) b.push(t.text.charAt(k), base + at + i + k);
        break;
      }
      case 'link': {
        // `[r]` and `[r][]`: the words are the name of the link's definition too,
        // so they are found, and never written over.
        if (/^\[\^[^\]]*\]$/.test(raw)) break; // a footnote mark: its number is drawn, not its name
        const n = b.map.length;
        walkInline(b, t.tokens, src, base, at);
        if (/^\[(?:\\[^]|[^\\\]])*\](?:\[\])?$/.test(raw)) for (let k = n; k < b.map.length; k++) b.map[k] = -1;
        break;
      }
      case 'strong': case 'em': case 'del':
        walkInline(b, t.tokens, src, base, at);
        break;
      case 'image':
        b.pictures.push(base + at + raw.length);
        break;
      case 'html': case 'br': case 'tag':
        if (/^<img\b/i.test(raw)) b.pictures.push(base + at + raw.length);
        break;
      default:
        if (t.tokens && t.tokens.length) walkInline(b, t.tokens, src, base, at);
    }
    if (raw) cursor = at + raw.length;
  }
}

// The names a document defines (`[r]: a.png`), for lexing one block of it: a
// picture or a link written with one (`![alt][r]`) is plain text to a lexer
// that has not seen the definition, and its name would be found and replaced.
// Only marked says what is one: `[TODO]: fix the clock`, or a line that goes on a
// paragraph, only looks like it and is on the page. A footnote's (`[^1]: …`) is its
// own rule (lib/spec-syntax.js) and always is one.
const DEFINITION = /^(?: {0,3}|[ \t]*>[ \t>]*|[ \t]+)\[((?:\\.|[^\[\]\\])+)\]:/;
const FOOTNOTE = /^[ \t>]*\[\^[^\]\s^]+\]:/;
let known = { lines: null, links: {} };
let links = {};
function lexBlocks(text) {
  try { return new marked.Lexer().lex(text); } catch (e) { return Object.assign([], { links: {} }); }
}
function linksOf(lines) {
  if (known.lines !== lines) {
    known = { lines, links: (lines || []).some((l) => l.indexOf(']:') > 0 && DEFINITION.test(l)) ? lexBlocks(lines.join('\n')).links : {} };
  }
  return known.links;
}
// The lines of an item or a quote that are a definition: nothing of them is shown.
function definitionLines(src) {
  const ls = src.split('\n');
  const out = new Set();
  if (!ls.some((l) => DEFINITION.test(l))) return out;
  const pad = /^[ \t]*/.exec(ls[0])[0].length;
  const tokens = lexBlocks(ls.map((l) => (/^[ \t]*$/.test(l.slice(0, pad)) ? l.slice(pad) : l)).join('\n'));
  if (Object.keys(tokens.links).length) {
    // marked keeps no token of one: it is a line that no text holds.
    const shown = new Set();
    (function read(all) {
      (all || []).forEach((t) => {
        if (t.type === 'list') t.items.forEach((i) => read(i.tokens));
        else if (t.type === 'blockquote') read(t.tokens);
        else t.raw.split('\n').forEach((l) => shown.add(l.trim()));
      });
    })(tokens);
    const bare = (i) => (ls[i] || '').replace(/^[ \t>]+/, '').trim();
    for (let i = 0; i < ls.length; i++) {
      if (!DEFINITION.test(ls[i]) || shown.has(bare(i))) continue;
      out.add(i);
      while (bare(i + 1) && !shown.has(bare(i + 1)) && !DEFINITION.test(ls[i + 1])) out.add(++i);
    }
  }
  ls.forEach((l, i) => { if (FOOTNOTE.test(l)) out.add(i); });
  return out;
}
function lexInline(text) {
  try {
    const lexer = new marked.Lexer();
    lexer.tokens.links = links;
    return lexer.inlineTokens(text);
  } catch (e) { return [{ type: 'text', raw: text, text }]; }
}
// One stretch of inline Markdown that starts at `base` in the block source.
function pushInline(b, text, base) {
  walkInline(b, lexInline(text), text, base, 0);
}

// Lines with their offsets in the block source.
function linesOf(src) {
  const out = [];
  let at = 0;
  for (const l of src.split('\n')) { out.push({ text: l, at }); at += l.length + 1; }
  return out;
}

// Strips a per-line prefix (blockquote `>`s) and returns the rest of the
// lines as one string plus where each of its characters sits in `src`.
function stripLines(src, re) {
  let text = '';
  const map = [];
  linesOf(src).forEach((l, i) => {
    if (i) { text += '\n'; map.push(l.at - 1); }
    const m = re.exec(l.text);
    const cut = m ? m[0].length : 0;
    text += l.text.slice(cut);
    for (let k = cut; k < l.text.length; k++) map.push(l.at + k);
  });
  return { text, map };
}

function pushMappedInline(b, stripped) {
  const sub = new Builder();
  pushInline(sub, stripped.text, 0);
  sub.pictures.forEach((p) => b.pictures.push(stripped.map[p - 1] + 1)); // where each ends
  for (let i = 0; i < sub.text.length; i++) {
    b.push(sub.text.charAt(i), sub.map[i] < 0 ? -1 : stripped.map[sub.map[i]]);
  }
}

// Splits a table row on its unescaped pipes; each cell's trimmed text and offset.
function tableCells(line) {
  const cells = [];
  let start = 0;
  const bounds = [];
  for (let i = 0; i < line.length; i++) {
    if (line.charAt(i) === '\\') { i++; continue; }
    if (line.charAt(i) === '|') { bounds.push([start, i]); start = i + 1; }
  }
  bounds.push([start, line.length]);
  bounds.forEach(([s, e], k) => {
    const raw = line.slice(s, e);
    if ((k === 0 || k === bounds.length - 1) && raw.trim() === '') return;
    const lead = raw.length - raw.replace(/^\s+/, '').length;
    cells.push({ text: raw.trim(), at: s + lead });
  });
  return cells;
}

// `lines`: the document's, for the names it defines.
function visibleText(src, kind, lines) {
  src = String(src);
  links = linksOf(lines || null);
  // A definition in an item or a quote is not on the page.
  if (kind === 'li' || kind === 'blockquote') {
    const gone = definitionLines(src);
    if (gone.size) src = src.split('\n').map((l, i) => (gone.has(i) ? ' '.repeat(l.length) : l)).join('\n');
  }
  return shownText(src, kind);
}
function shownText(src, kind) {
  const b = new Builder();
  if (kind === 'none') return b;
  if (kind === 'code' || kind === 'diagram') {
    const ls = linesOf(src);
    const fence = FENCE_RE.exec(ls[0].text);
    const math = /^ {0,3}\$\$/.test(ls[0].text);
    let body = ls;
    if (fence || math) {
      body = ls.slice(1);
      const last = body[body.length - 1];
      if (last && (fence ? new RegExp('^ {0,3}' + fence[2].charAt(0) + '{' + fence[2].length + ',}\\s*$').test(last.text)
        : /^\s*\$\$\s*$/.test(last.text))) body = body.slice(0, -1);
    }
    body.forEach((l, i) => {
      if (i) b.push('\n', -1);
      let cut = 0;
      if (!fence && !math) { const m = /^( {1,4}|\t)/.exec(l.text); cut = m ? m[0].length : 0; }
      for (let k = cut; k < l.text.length; k++) b.push(l.text.charAt(k), l.at + k);
    });
    return b;
  }
  if (kind === 'heading') {
    const ls = linesOf(src);
    const m = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(ls[0].text);
    if (m) {
      let text = ls[0].text.slice(m[0].length);
      const close = /(?:^|[ \t]+)#+[ \t]*$/.exec(text);
      if (close) text = text.slice(0, close.index);
      pushInline(b, text, m[0].length);
    } else {
      pushInline(b, ls[0].text, 0); // a setext heading: its text line
    }
    return b;
  }
  if (kind === 'li') {
    const m = /^(\s*)([-*+]|\d{1,9}[.)])([ \t]+|$)(\[[ xX]\](?:[ \t]+|$))?/.exec(src);
    const cut = m ? m[0].length : 0;
    pushInline(b, src.slice(cut), cut);
    return b;
  }
  if (kind === 'blockquote') {
    pushMappedInline(b, stripLines(src, /^(?: {0,3}> ?)+/));
    return b;
  }
  if (kind === 'table') {
    linesOf(src).forEach((l, i) => {
      if (i === 1 || l.text.trim() === '') return;
      tableCells(l.text).forEach((c) => { b.brk(); pushInline(b, c.text, l.at + c.at); });
    });
    return b;
  }
  pushInline(b, src, 0); // paragraph
  return b;
}

// ── matching ───────────────────────────────────────────────────────────────
function lowerUnits(s) {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charAt(i).toLowerCase();
    out += c.length === 1 ? c : s.charAt(i);
  }
  return out;
}
const WORD_RE = /[\p{L}\p{N}_]/u;
function isWordAt(s, i) { return i >= 0 && i < s.length && WORD_RE.test(s.charAt(i)); }

// Every non-overlapping occurrence of `query` in `text`, left to right.
// opts: { caseSensitive, wholeWord }.
function findAll(text, query, opts) {
  const o = opts || {};
  const q = String(query || '');
  if (!q) return [];
  const hay = o.caseSensitive ? String(text) : lowerUnits(String(text));
  const needle = o.caseSensitive ? q : lowerUnits(q);
  const out = [];
  let i = hay.indexOf(needle);
  while (i !== -1) {
    const end = i + needle.length;
    const ok = !o.wholeWord || (!(isWordAt(hay, i - 1) && isWordAt(hay, i)) && !(isWordAt(hay, end) && isWordAt(hay, end - 1)));
    if (ok) { out.push({ start: i, end }); i = hay.indexOf(needle, end); } else i = hay.indexOf(needle, i + 1);
  }
  return out;
}

// The source range a visible match covers, or null when it does not map to
// consecutive source characters (straddles a marker, an escape, an entity).
function sourceRange(map, m) {
  const s = map[m.start];
  if (s === undefined || s < 0) return null;
  for (let i = m.start + 1; i < m.end; i++) if (map[i] !== s + (i - m.start)) return null;
  return { start: s, end: s + (m.end - m.start) };
}

// Writes `replacement` over each replaceable match in `src`. Returns the new
// source and how many matches were written / skipped. The replacement goes in
// as typed (it is Markdown like the rest of the line).
function replaceMatches(src, map, matches, replacement) {
  const ranges = [];
  let skipped = 0;
  for (const m of matches) {
    const r = sourceRange(map, m);
    if (r) ranges.push(r); else skipped++;
  }
  ranges.sort((x, y) => y.start - x.start);
  let out = String(src);
  for (const r of ranges) out = out.slice(0, r.start) + replacement + out.slice(r.end);
  return { src: out, replaced: ranges.length, skipped };
}

return { kindOf, visibleText, findAll, sourceRange, replaceMatches, tableCells };
});
