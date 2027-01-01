'use strict';
// The text of a document as its reader sees it, and where each character of it
// stands in the Markdown source: what a review comment is placed by (lib/review.js,
// docs/claude/review.md). Pure, node only.
//
// The text is kept without any white space, because the page and the source
// disagree about it (a wrapped line, a list's indent, two blocks with nothing
// between them). A picture, a diagram and a formula are one character each (OBJ).
// lib/review-ui.js reads the same text off a page; what is left out there
// (SKIP) and here has to agree: a footnote's number, a callout's label.
const { marked } = require('marked');
require('./md2doc.js'); // its extensions: footnotes, formulas, callouts, …
require('./task-items.js');
const { parseFrontMatter } = require('./spec-syntax.js');

const OBJ = '\uFFFC';
// What counts as no character at all, in the source and on the page.
const SPACE = /[\s\u200B\u200C\u200D\u2060\uFEFF\u00AD]/;
// The fences lib/md2doc.js draws (renderer.code), spelled exactly so.
const DRAWN = new Set(['mermaid', 'dot', 'graphviz', 'wavedrom', 'math']);
const FENCE = /^ {0,3}(?:`{3,}|~{3,})/;

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00A0', copy: '©', reg: '®', trade: '™', deg: '°',
  plusmn: '±', micro: 'µ', middot: '·', times: '×', divide: '÷', hellip: '…', mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”', bull: '•', sect: '§', para: '¶', laquo: '«', raquo: '»', larr: '←', uarr: '↑', rarr: '→', darr: '↓',
  harr: '↔', rArr: '⇒', lArr: '⇐', hArr: '⇔', le: '≤', ge: '≥', ne: '≠', asymp: '≈', equiv: '≡', infin: '∞', sum: '∑', radic: '√',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', sigma: 'σ',
  Sigma: 'Σ', tau: 'τ', phi: 'φ', omega: 'ω', Omega: 'Ω', ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', shy: '\u00AD',
  sup1: '¹', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', frac34: '¾', not: '¬', and: '∧', or: '∨', check: '✓' };
const ENTITY = /^&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]*);/;
function decode(name) {
  if (name[0] !== '#') return Object.prototype.hasOwnProperty.call(NAMED, name) ? NAMED[name] : null;
  const n = /^#[xX]/.test(name) ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return n > 0 && n <= 0x10FFFF && !(n >= 0xD800 && n < 0xE000) ? String.fromCodePoint(n) : '\uFFFD';
}

function squeeze(s) {
  let out = '';
  for (const c of String(s)) if (!SPACE.test(c)) out += c;
  return out;
}

// A stretch of source seen by one level of the lexer: its characters without
// white space, the line ends kept, and the place of each in the source.
function viewOf(text, base) {
  let t = '';
  const at = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n' || !SPACE.test(c)) { t += c; at.push(base + i); }
  }
  return { t, at };
}

// Where the characters of `raw` (a token of this level) stand in `view`, from
// `from` on: one index for each character of raw, -1 for white space. marked
// changes only white space, and a table's `\|`. Null when it is not there.
function align(view, from, raw) {
  const want = [];
  for (let k = 0; k < raw.length; k++) if (!SPACE.test(raw[k])) want.push(k);
  const pos = new Array(raw.length).fill(-1);
  if (!want.length) return { pos, start: from, end: from };
  const first = raw[want[0]];
  for (let s = from; s < view.t.length; s++) {
    if (view.t[s] !== first && !(view.t[s] === '\\' && first === '|')) continue;
    let i = s;
    let k = 0;
    while (k < want.length && i < view.t.length) {
      const v = view.t[i];
      if (v === raw[want[k]]) { pos[want[k]] = i; k++; i++; } else if (v === '\n' || (v === '\\' && raw[want[k]] === '|')) i++;
      else break;
    }
    if (k === want.length) return { pos, start: s, end: i };
  }
  return null;
}

// The level below a list item or a quote: `text` is what marked lexes again, each
// of its lines the end of the same line of the source (the marker, the `>` and the
// indent are what is gone).
function innerView(view, start, end, text) {
  const lines = [];
  let from = start;
  for (let i = start; i <= end; i++) {
    if (i === end || view.t[i] === '\n') { lines.push([from, i]); from = i + 1; }
  }
  let t = '';
  const at = [];
  String(text).split('\n').forEach((l, n) => {
    if (n) { t += '\n'; at.push(-1); }
    const own = squeeze(l);
    const line = lines[n];
    const held = line && view.t.slice(line[0], line[1]).endsWith(own);
    t += own;
    for (let k = 0; k < own.length; k++) at.push(held ? view.at[line[1] - own.length + k] : -1);
  });
  return { t, at };
}

// readDocument(text) -> {
//   src      the text with \n line ends (every offset below is into it)
//   text     the visible characters
//   units    for each of them { at, end, fmt }: its source, an escape's backslash
//            and the whole of an entity included; at -1 when it cannot be told.
//            fmt: the marks it stands in, outermost first ('strong code', 'pre', …)
//   blocks   the top-level blocks: { type, from, to } in characters of `text`, and
//            { at, end } in the source. Of a table and a list also `parts`, the same of
//            each row (the first: the header and the line under it) and item
//   shape    the kinds of all blocks and the size of every table, as one string
// }
function readDocument(input) {
  const src = String(input).replace(/\r\n?/g, '\n');
  const units = [];
  const blocks = [];
  let text = '';
  let shape = '';
  let marks = [];
  let parts = null; // of the top-level block being read
  const part = (own, from, at, end) => { if (own) own.push({ from, to: text.length, at, end }); };

  const push = (c, at, end) => { text += c; units.push({ at, end, fmt: marks.join(' ') }); };
  const object = (view, a) => push(OBJ, view.at[a.start], view.at[a.end - 1] + 1);
  const inside = (mark, run) => { marks = marks.concat(mark); run(); marks = marks.slice(0, -1); };

  // Words as the source spells them: an entity is the character it stands for,
  // unless what is shown is the source itself (`literal`).
  function words(view, a, raw, literal) {
    for (let k = 0; k < raw.length; k++) {
      if (a.pos[k] < 0) continue;
      const at = view.at[a.pos[k]];
      const m = !literal && raw[k] === '&' ? ENTITY.exec(raw.slice(k, k + 40)) : null;
      const shown = m ? decode(m[1]) : null;
      if (shown !== null) {
        const last = view.at[a.pos[k + m[0].length - 1]];
        for (const c of shown) if (!SPACE.test(c)) for (const u of c.split('')) push(u, at, last + 1);
        k += m[0].length - 1;
      } else push(raw[k], at, at + 1);
    }
  }

  // Raw HTML: the words between its tags.
  function html(view, a, raw) {
    const TAG = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|svg)\b[\s\S]*?(?:<\/\1\s*>|$)|<\/?[A-Za-z][^<>]*>|<[!?][^>]*>/gi;
    let from = 0;
    const upTo = (to) => {
      const bare = raw.slice(from, to);
      if (squeeze(bare)) words(view, { pos: a.pos.slice(from, to) }, bare);
    };
    for (let m = TAG.exec(raw); m; m = TAG.exec(raw)) {
      upTo(m.index);
      from = m.index + m[0].length;
      if (/^<(?:img|svg)\b/i.test(m[0])) push(OBJ, view.at[a.pos[m.index]], view.at[a.pos[from - 1]] + 1);
    }
    upTo(raw.length);
  }

  function inline(view, from, tokens) {
    let cur = from;
    let drawing = 0; // inside an <svg> written in a line
    for (const t of tokens || []) {
      const raw = String(t.raw || '');
      const a = align(view, cur, raw);
      if (!a) continue;
      if (t.type === 'html' && /^<svg\b/i.test(raw)) { if (!drawing) object(view, a); drawing++; }
      if (t.type === 'html' && /^<\/svg/i.test(raw) && drawing) { drawing--; cur = a.end; continue; }
      if (!drawing) leaf(view, a, t, raw);
      cur = a.end;
    }
  }
  function leaf(view, a, t, raw) {
    switch (t.type) {
      case 'text':
        if (t.tokens && t.tokens.length) inline(view, a.start, t.tokens);
        else words(view, a, raw);
        break;
      case 'escape': push(t.text, view.at[a.start], view.at[a.end - 1] + 1); break;
      case 'codespan': {
        const ticks = /^`+/.exec(raw)[0].length;
        const body = raw.slice(ticks, raw.length - ticks);
        inside('code', () => { for (let k = 0; k < body.length; k++) if (a.pos[ticks + k] >= 0) push(body[k], view.at[a.pos[ticks + k]], view.at[a.pos[ticks + k]] + 1); });
        break;
      }
      case 'strong': case 'em': case 'del': case 'link': case 'subscript': case 'superscript':
        inside(t.type, () => inline(view, a.start, t.tokens));
        break;
      case 'citation': { // [[ref]] is shown as [ref]
        const body = align(view, a.start + 1, '[' + t.body + ']');
        if (body) inside('link', () => words(view, body, '[' + t.body + ']', true));
        break;
      }
      case 'image': case 'inlineKatex': object(view, a); break;
      case 'html': if (/^<img\b/i.test(raw)) object(view, a); break;
      case 'br': case 'footnoteRef': case 'def': break;
      default: if (t.tokens) inline(view, a.start, t.tokens);
    }
  }

  function block(view, a, t) {
    const raw = String(t.raw || '');
    const own = parts;
    parts = null;
    shape += t.type + ';';
    switch (t.type) {
      case 'frontMatter': {
        let cur = a.start;
        for (const e of t.frontMatter.entries) {
          const key = align(view, cur, e.key + ':');
          if (!key) continue;
          cur = key.end;
          for (const c of squeeze(e.label)) push(c, view.at[key.start], view.at[key.end - 1]);
          const value = align(view, cur, e.value);
          if (value) { words(view, value, e.value, true); cur = value.end; }
        }
        break;
      }
      case 'heading': case 'paragraph': case 'text':
        if (t.tokens) inline(view, a.start, t.tokens); else words(view, a, raw);
        break;
      case 'footnoteDef': {
        const label = align(view, a.start, '[^' + t.label + ']:');
        level(innerView(view, label ? label.end : a.start, a.end, t.text), t.tokens, true);
        break;
      }
      case 'list':
        shape += '(';
        listItems(view, a, t, own);
        shape += ')';
        break;
      case 'blockquote': {
        const inner = innerView(view, a.start, a.end, t.text);
        level(inner, t.tokens, false, t.callout ? inner.t.indexOf('\n') + 1 || inner.t.length : 0);
        break;
      }
      case 'table': {
        shape += t.header.length + 'x' + t.rows.length + ';';
        const starts = [a.start];
        for (let i = a.start; i < a.end; i++) if (view.t[i] === '\n') starts.push(i + 1);
        const cells = (row, line) => {
          let cur = starts[line];
          row.forEach((c) => {
            const whole = align(view, cur, c.text);
            if (!squeeze(c.text) || !whole) return;
            inside('cell', () => inline(view, whole.start, c.tokens));
            cur = whole.end;
          });
        };
        starts.push(a.end + 1);
        const line = (row, first, last) => {
          const from = text.length;
          cells(row, first);
          if (starts[last + 1]) part(own, from, view.at[starts[first]], view.at[starts[last + 1] - 2] + 1);
        };
        line(t.header, 0, 1);
        t.rows.forEach((row, n) => line(row, n + 2, n + 2));
        break;
      }
      case 'code': {
        if (DRAWN.has(t.lang)) { object(view, a); break; }
        const cur = FENCE.test(raw.replace(/^\n+/, '')) ? view.t.indexOf('\n', a.start) + 1 || a.end : a.start;
        const body = align(view, cur, t.text);
        if (body) inside('pre', () => { for (let k = 0; k < t.text.length; k++) if (body.pos[k] >= 0) push(t.text[k], view.at[body.pos[k]], view.at[body.pos[k]] + 1); });
        break;
      }
      case 'blockKatex': object(view, a); break;
      case 'html': html(view, a, raw); break;
      case 'space': case 'hr': case 'def': break;
      default: if (t.tokens) level(view, t.tokens, false, a.start);
    }
  }
  function listItems(view, a, t, parts) {
    let cur = a.start;
    for (const item of t.items) {
      const own = align(view, cur, item.raw);
      if (!own) continue;
      shape += 'li' + (item.task ? 't' : '') + ';';
      const from = text.length;
      level(innerView(view, own.start, own.end, item.text), item.tokens);
      part(parts, from, view.at[own.start], view.at[own.end - 1] + 1);
      cur = own.end;
    }
  }
  // `inlineToo`: the tokens may be a line's own, with no block around them.
  function level(view, tokens, inlineToo, from) {
    let cur = from || 0;
    for (const t of tokens || []) {
      if (t.type === 'space') continue;
      const a = align(view, cur, String(t.raw || ''));
      if (!a) continue;
      if (inlineToo && !/^(?:paragraph|list|blockquote|code|table|heading|html|hr|blockKatex)$/.test(t.type)) leaf(view, a, t, String(t.raw));
      else block(view, a, t);
      cur = a.end;
    }
  }

  const view = viewOf(src, 0);
  let cur = 0;
  for (const t of marked.lexer(src)) {
    if (t.type === 'space') continue;
    const a = align(view, cur, String(t.raw || ''));
    if (!a || a.end === a.start) continue;
    const from = text.length;
    const own = t.type === 'table' || t.type === 'list' ? [] : undefined;
    parts = own || null;
    block(view, a, t);
    blocks.push({ type: t.type, from, to: text.length, at: view.at[a.start], end: view.at[a.end - 1] + 1, parts: own });
    cur = a.end;
  }
  return { src, text, units, blocks, shape };
}

module.exports = { readDocument, squeeze, OBJ, SPACE, parseFrontMatter };
