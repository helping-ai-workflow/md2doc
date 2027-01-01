'use strict';
// A document read for lib/compare.js: its blocks as a tree of nodes, each with the
// key it is compared by and its place in the source, and the words of each text
// with theirs. The tokens are marked's own, as the renderer gets them.
//
// A node: { kind, token, key, soft, plain, raw, s, e, root, … }. `s`..`e` are lines
// of its frame, `root` the document's line. `key` is what a reader sees, so two
// blocks with the same key are the same; `soft` is the key with its numbers hidden.
//
// A frame is one level of blocks: the document, or what a list item or a quote
// holds, its lines without the marker and the indent in front of them.
const { marked } = require('marked');
const captions = require('./captions.js');
const numbering = require('./numbering.js');
const { parseFrontMatter, FRONT_MATTER_LABELS } = require('./spec-syntax.js');

const DIAGRAMS = new Set(['mermaid', 'dot', 'graphviz', 'wavedrom', 'math']);
const CJK = '\\u2e80-\\u2fff\\u3000-\\u303f\\u3040-\\u30ff\\u3100-\\u312f\\u3400-\\u4dbf\\u4e00-\\u9fff\\uac00-\\ud7af\\uf900-\\ufaff\\ufe30-\\ufe4f\\uff00-\\uffef';
const IS_CJK = new RegExp('[' + CJK + ']');
// A space, a number with its points, a word, or one character (Chinese goes by characters).
const PIECE = new RegExp('\\s+|\\d+(?:\\.\\d+)+|(?:(?![' + CJK + '])[\\p{L}\\p{N}\\p{M}_])+|[^\\s]', 'gu');
const NUM = '\\d+(?:[.．\\-－–]\\d+)*';
// A number that names a figure, a table or a section: `圖 2`, `表 3-1`, `第 3 節`, `3.2 節`, `§3.2`.
const NAMED = new RegExp('(圖|表|Figure|Fig\\.|Table|Section|Sec\\.|§)(\\s*)(' + NUM + ')|(第\\s*)?(' + NUM + ')(?=\\s*[節章])', 'gi');

function lexDocument(text) {
  return new marked.Lexer(marked.defaults).lex(text);
}

// What a line written back may end in: nothing of a marker's own space.
const tidyLine = (l) => (/^[ \t>]*$/.test(l) ? l.replace(/[ \t]+$/, '') : l);

// ── words ──

// What is in the picture files an html text shows: the same text with other
// bytes behind it is another picture.
function filesIn(doc, src) {
  return [...src.matchAll(/<(?:img|source)\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)]
    .map((m) => '\u0001' + doc.assets.keyOf(doc.side, (m[1] || m[2] || m[3] || '').replace(/&amp;/g, '&'))).join('');
}
const BARE_DOC = { side: 'new', links: {}, notes: null, linked: new Set(), pictured: new Set(), assets: { keyOf: (side, href) => href } };
// The name of the definition an image takes its address from, or null for one that has its own.
function refOf(raw, doc) {
  if (!raw.endsWith(']')) return null;
  const m = /\]\[([^\]]*)\]$/.exec(raw);
  const tag = tagOf(m ? m[1] || raw.slice(2, raw.lastIndexOf('][')) : raw.slice(2, -1));
  doc.pictured.add(tag);
  return tag;
}
const tagOf = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();
const VOID = /^<(?:br|img|hr|input|wbr|area|col|embed|source|track)\b/i;
const OPEN = /^<([a-zA-Z][\w-]*)(?:\s[^>]*)?>$/;
const squash = (s) => s.replace(/\s+/g, ' ').trim();
const noId = (s) => s.replace(/\s(?:id|name)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+)/gi, '');

// The atoms of a text: { atoms, all }, `atoms` what is seen, `all` with what is
// not (anchors, comments, a line's end between Chinese words) between them.
// An atom's `marks` are the emphasis, links and tags around it, outermost first;
// `s`..`e` is its stretch of the text.
function atomsOf(text, doc, given) {
  const d = doc || BARE_DOC;
  let tokens = given;
  if (!tokens) {
    const lexer = new marked.Lexer(marked.defaults);
    lexer.tokens.links = d.links || {};
    if (d.notes) lexer.tokens.md2docFootnotes = d.notes;
    tokens = text ? lexer.inlineTokens(text, []) : [];
  }
  const all = [];
  const add = (x, marks) => {
    const a = Object.assign({ marks, seen: true, size: 1, token: null, plain: '' }, x);
    all.push(a);
    return a;
  };
  const walk = (list, at0, marks) => {
    let at = at0;
    const ends = list.map((t) => { const s = at; at += (t.raw || '').length; return s; });
    for (let k = 0; k < list.length; k++) {
      const t = list[k];
      const s = ends[k];
      const e = s + (t.raw || '').length;
      if (t.type === 'html' && OPEN.test(t.raw) && !VOID.test(t.raw) && !/\/>$/.test(t.raw)) {
        const name = OPEN.exec(t.raw)[1].toLowerCase();
        let depth = 1;
        let close = -1;
        for (let q = k + 1; q < list.length; q++) {
          if (list[q].type !== 'html') continue;
          const m = /^<(\/?)([a-zA-Z][\w-]*)/.exec(list[q].raw);
          if (!m || m[2].toLowerCase() !== name) continue;
          depth += m[1] ? -1 : 1;
          if (!depth) { close = q; break; }
        }
        if (close > k + 1) {
          const text0 = t.text === undefined ? t.raw : t.text;
          const c = { sig: squash(noId(t.raw)).toLowerCase(), cs: s, ce: ends[close] + list[close].raw.length, first: -1, last: -1, token: null,
            open: d.side === 'old' ? noId(text0) : text0, close: list[close].text || list[close].raw };
          const from = all.length;
          walk(list.slice(k + 1, close), e, marks.concat(c));
          // Nothing to see in it: an anchor with a comment in it.
          if (all.slice(from).every((x) => !x.seen)) for (const x of all.slice(from)) x.hollow = true;
          k = close;
          continue;
        }
      }
      if (t.type === 'text' && !t.tokens && t.raw === t.text) { textAtoms(t, s, marks); continue; }
      const inner = INSIDE[t.type] && t.tokens && t.tokens.length ? t.tokens : null;
      if (inner && !(t.type === 'link' && t.raw[0] !== '[')) {
        const raw = inner.map((x) => x.raw).join('');
        const from = t.raw.indexOf(raw, t.type === 'text' ? 0 : 1);
        if (from >= 0) {
          if (t.type === 'text') { walk(inner, s + from, marks); continue; }
          let sig = t.type;
          let href;
          if (t.type === 'link') {
            const ref = /\]\[([^\]]*)\]$/.exec(t.raw) || (t.raw.endsWith(']') ? [0, t.raw.slice(1, -1)] : null);
            if (ref) { const tag = tagOf(ref[1] || t.raw.slice(1, t.raw.lastIndexOf('][', t.raw.length - 2))); d.linked.add(tag); sig = 'link[' + tag + ']'; }
            else { sig = 'link:' + t.href + '\u0003' + (t.title || ''); href = t.href; }
          }
          walk(inner, s + from, marks.concat({ sig, href, cs: s, ce: e, first: -1, last: -1, token: t, open: null, close: null }));
          continue;
        }
      }
      single(t, s, e, marks);
    }
  };
  const single = (t, s, e, marks) => {
    const a = { token: t, s, e };
    switch (t.type) {
      case 'escape': a.key = t.text; a.plain = unescapeText(t.text); break;
      case 'codespan': a.key = 'code:' + t.text; a.plain = unescapeText(t.text); a.size = Math.min(8, a.plain.length); break;
      case 'br': a.key = '<br>'; a.plain = ' '; break;
      case 'image': a.key = 'img:' + d.assets.keyOf(d.side, t.href) + '\u0001' + (t.title || '') + '\u0001' + t.text; a.same = 'img:' + t.href + '\u0001' + (t.title || '') + '\u0001' + t.text; a.plain = t.text || '圖片'; a.size = 6; a.image = true; a.ref = refOf(t.raw, d); break;
      case 'html':
        if (/^<br\b/i.test(t.raw)) { a.key = '<br>'; a.plain = ' '; }
        else if (/^<(?:img|input|svg|video|hr)\b/i.test(t.raw)) { a.same = squash(noId(t.raw)); a.key = a.same + filesIn(d, t.raw); a.plain = '圖片'; a.size = 6; a.image = a.key !== a.same; }
        else { a.key = ''; a.seen = false; a.size = 0; }
        break;
      case 'inlineKatex': a.key = 'math:' + squash(t.text); a.plain = t.text; a.size = 5; break;
      case 'footnoteRef': a.key = 'note:' + t.label; a.plain = '[註 ' + t.label + ']'; a.size = 2; break;
      case 'link': a.key = 'url:' + t.href; a.plain = t.text || t.href; a.size = 6; break;
      default: a.key = t.type + ':' + squash(t.raw || ''); a.plain = unescapeText(t.text || t.raw || ''); a.size = Math.max(1, Math.min(12, a.plain.length));
    }
    add(a, marks);
  };
  const textAtoms = (t, s, marks) => {
    const named = [];
    for (const m of t.raw.matchAll(NAMED)) {
      const num = m[3] || m[5];
      const word = (m[1] || '').toLowerCase();
      const kind = !m[1] || /^sec|§/.test(word) ? 'sec' : /^(?:圖|fig)/.test(word) ? 'fig' : 'tab';
      const at = m.index + (m[3] ? m[1].length + m[2].length : (m[4] || '').length);
      named.push({ s: at, e: at + num.length, kind, num });
    }
    // `[3.2 時序](#32-時序)`: the number of the heading it leads to.
    const link = marks.find((c) => c.href && c.href[0] === '#');
    if (link && !named.length && s === link.cs + 1) {
      const m = /^\d+(?:\.\d+)*(?=[.．、\s\u3000]|$)/.exec(t.raw);
      if (m) named.push({ s: 0, e: m[0].length, kind: 'sec', num: m[0] });
    }
    let from = 0;
    const piece = (a, b, extra) => add(Object.assign({ token: Object.assign({}, t, { raw: t.raw.slice(a, b), text: t.raw.slice(a, b) }), s: s + a, e: s + b, plain: t.raw.slice(a, b), key: t.raw.slice(a, b) }, extra), marks);
    const plainPieces = (a, b) => {
      for (const m of t.raw.slice(a, b).matchAll(PIECE)) {
        const w = m[0];
        const i = a + m.index;
        if (/^\s/.test(w)) piece(i, i + w.length, { key: ' ', plain: ' ', size: 0, space: true, line: w.includes('\n') });
        else piece(i, i + w.length, { size: IS_CJK.test(w) ? 1 : Math.min(8, w.length) });
      }
    };
    for (const n of named) {
      plainPieces(from, n.s);
      const id = n.kind + ':' + n.num;
      piece(n.s, n.e, { key: id, size: n.num.length, num: { kind: n.kind, value: n.num, mask: id } });
      from = n.e;
    }
    plainPieces(from, t.raw.length);
  };
  walk(tokens, 0, []);
  // A space at either end, and a line that ends between two Chinese characters, are nothing to see.
  const solid = all.filter((x) => x.seen);
  solid.forEach((x, i) => {
    if (!x.space) return;
    let p = i - 1;
    while (p >= 0 && solid[p].space) p--;
    let n = i + 1;
    while (n < solid.length && solid[n].space) n++;
    const a = solid[p];
    const b = solid[n];
    if (!a || !b || a.key === '<br>' || b.key === '<br>' || p !== i - 1 || (x.line && IS_CJK.test(a.plain.slice(-1)) && IS_CJK.test(b.plain[0] || ''))) x.seen = false;
  });
  const out = index({ all, tokens });
  return out;
}
const INSIDE = { strong: 1, em: 1, del: 1, link: 1, subscript: 1, superscript: 1, text: 1 };
// The seen atoms numbered, and each mark told which of them it holds.
function index(r) {
  r.atoms = [];
  r.all.forEach((x, i) => {
    x.i = i;
    const n = r.atoms.length;
    if (!x.seen) return;
    for (const c of x.marks) { if (c.first < 0 || c.first > n) c.first = n; c.last = Math.max(c.last, n); }
    const sig = x.marks.map((c) => c.sig).join('\u0001');
    x.sig0 = sig + '\u0002' + (x.same || x.key);
    x.text = x.token ? x.token.raw : '';
    x.key = sig + '\u0002' + x.key;
    r.atoms.push(x);
  });
  return r;
}
function unescapeText(s) {
  return String(s).replace(/&(amp|lt|gt|quot|#39);/g, (m, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[c]));
}
const plainOf = (atoms) => atoms.map((x) => x.plain).join('');
const keyOf = (atoms) => atoms.map((x) => x.key).join('\u0005');
// A key with the numbers in it hidden.
const softOf = (key) => key.replace(/\d+(?:[.\-]\d+)*/g, '0');

// A text that is changed word by word: its atoms, and where each of its offsets
// stands in the lines of the frame. `own` is the number a heading or a caption
// carries: it is not one of its words.
class Inline {
  constructor(text, doc, lines, read) {
    this.text = text;
    this.doc = doc;
    this.lines = lines; // [{ line, col }] for each line of the text
    this.read = read || ((t) => atomsOf(t, doc));
    this.from = 0;
    this.to = text.length;
    this.own = null;
    this.ownAt = 0;
    this.ownTo = -1;
    Object.assign(this, pick(this.read(text)));
  }
  place(off) {
    let k = 0;
    let at = 0;
    for (;;) {
      const n = this.text.indexOf('\n', at);
      if (n < 0 || off <= n || k >= this.lines.length - 1) break;
      at = n + 1;
      k++;
    }
    return { line: this.lines[k].line, col: this.lines[k].col + off - at };
  }
  // Its own number, written at `col` of a line, taken out of its words.
  number(line, col, num) {
    const mine = this.all.filter((x) => { const p = this.place(x.s); return p.line === line && p.col >= col && p.col + (x.e - x.s) <= col + num.length; });
    if (!mine.length || mine.map((x) => x.text).join('') !== num) return;
    this.words = pick(this.read(this.text));
    for (const x of mine) { x.seen = false; x.ownNum = true; }
    this.own = num;
    this.ownAt = mine[0].s;
    this.ownTo = mine[mine.length - 1].e;
    for (const x of this.all) { for (const c of x.marks) { c.first = -1; c.last = -1; } if (x.key) x.key = x.key.slice(x.key.lastIndexOf('\u0002') + 1); }
    Object.assign(this, pick(index(this)));
  }
  // The same with the number as words: the other side has none.
  numbered() {
    if (!this.own) return this;
    return Object.assign(Object.create(Inline.prototype), this, this.words, { own: null, ownTo: -1 });
  }
}
const pick = (r) => ({ atoms: r.atoms, all: r.all });

// ── lines ──

const trimEndLines = (raw) => raw.replace(/\s+$/, '').split('\n');

class Frame {
  constructor(doc, lines, base, inner, prefix, from) {
    this.doc = doc;
    this.lines = lines;
    this.base = base;
    this.inner = inner;
    this.prefix = prefix;
    this.from = from || 0;
    this.tail = [];
    const first = doc.lines[base] || '';
    this.firstPrefix = inner ? first.slice(0, this.cut(0, 0)) : '';
  }
  // The column of the document's line that column `col` of line `i` stands at.
  cut(i, col) {
    if (!this.inner) return col;
    const root = this.doc.lines[this.base + i] || '';
    const line = this.lines[i] || '';
    if (root.endsWith(line)) return root.length - line.length + col;
    const solid = line.trim();
    const at = root.lastIndexOf(solid);
    return at < 0 ? Math.min(root.length, col) : Math.max(0, at - line.indexOf(solid) + col);
  }
}

// ── blocks ──

function parseDocument(source, o) {
  const text = String(source).replace(/^\ufeff/, '').replace(/\r\n|\r/g, '\n');
  const doc = { side: o.side, assets: o.assets, text, lines: text.split('\n'), linked: new Set(), pictured: new Set(), defs: new Map(), slugs: new Map() };
  const tokens = lexDocument(text);
  doc.tokens = tokens;
  doc.links = tokens.links || {};
  doc.notes = tokens.md2docFootnotes || null;
  doc.model = numbering.read(doc.lines);
  doc.frame = new Frame(doc, doc.lines, 0, false, '', 0);
  doc.nodes = readFrame(doc, doc.frame, tokens, true);
  doc.tail = doc.frame.tail;
  numbersOf(doc);
  return doc;
}

const BLANK_ROW = '<div class="md-blank"></div>\n';
function readFrame(doc, frame, tokens, root) {
  const nodes = [];
  let at = frame.from;
  let lead = [];
  let rows = null;
  if (root && /\n[ \t]*\n[ \t]*\n|^[ \t]*\n/.test(doc.text)) {
    const map = require('./editor/blockmap.js').buildBlockMap(doc.text);
    if (map.rowsBefore.length === tokens.length) rows = map.rowsBefore;
  }
  const caps = root ? captions.planCaptions(tokens).captions : new Map();
  let openTables = 0;
  tokens.forEach((t, i) => {
    if (rows && openTables <= 0) for (let k = 0; k < rows[i]; k++) lead.push({ type: 'html', block: true, pre: false, raw: '', text: BLANK_ROW });
    if (t.type === 'space') return;
    if (t.type === 'html') {
      const src = t.raw.replace(/<!--[\s\S]*?-->/g, '');
      openTables = Math.max(0, openTables + (src.match(/<table\b/gi) || []).length - (src.match(/<\/table\s*>/gi) || []).length);
    }
    const want = (t.type === 'paragraph' || t.type === 'text' ? t.text : t.raw).split('\n').map((l) => l.trim());
    const first = want.find((l) => l) || '';
    let s = at;
    while (s < frame.lines.length && frame.lines[s].trim() !== first) s++;
    if (s >= frame.lines.length) { s = at; while (s < frame.lines.length && !frame.lines[s].trim()) s++; }
    const count = t.type === 'paragraph' || t.type === 'text' ? t.text.replace(/\s+$/, '').split('\n').length
      : trimEndLines(t.raw.replace(/^(?:[ \t]*\n)+/, '')).length;
    const e = Math.min(frame.lines.length, s + count);
    noteDefs(doc, frame, at, s);
    at = e;
    const node = readNode(doc, frame, t, s, e, caps.get(i));
    if (!node) { lead.push(t); return; }
    node.token = node.token || t;
    node.s = s;
    node.e = e;
    node.root = frame.base + s;
    node.raw = frame.lines.slice(s, e).join('\n');
    node.soft = node.soft || softOf(node.key);
    if (caps.get(i)) node.caption = node.token.mdCaption = caps.get(i);
    node.lead = lead;
    lead = [];
    nodes.push(node);
  });
  noteDefs(doc, frame, at, frame.lines.length);
  frame.tail = lead;
  return nodes;
}
// The `[name]: address` lines between two blocks.
function noteDefs(doc, frame, from, to) {
  for (let i = from; i < to; i++) {
    if (!/^ {0,3}\[[^\]]/.test(frame.lines[i])) continue;
    const lexer = new marked.Lexer(marked.defaults);
    const d = lexer.tokenizer.def(frame.lines.slice(i, to).join('\n') + '\n');
    if (!d) continue;
    const end = i + trimEndLines(d.raw).length;
    if (!doc.defs.has(d.tag)) doc.defs.set(d.tag, { href: d.href, title: d.title || '', label: /\[([^\]]*)\]/.exec(frame.lines[i])[1], line: frame.base + i, end: frame.base + end, frame, s: i, e: end });
    i = end - 1;
  }
}

// Each line of a text at its place in the frame's lines from `s` on.
function linesAt(text, frame, s, e) {
  let at = s;
  return text.split('\n').map((t, k) => {
    let q = at;
    while (q < e - 1 && frame.lines[q].trim() !== t.trim() && !(k === 0 && frame.lines[q].trimEnd().endsWith(t.trim()) && t.trim())) q++;
    at = Math.min(q + 1, e - 1 < s ? s : e - 1);
    const line = frame.lines[q] || '';
    const solid = t.trim();
    const col = line.endsWith(t) ? line.length - t.length : solid ? line.lastIndexOf(solid) - t.indexOf(solid) : line.length;
    return { line: q, col: Math.max(0, col) };
  });
}

function readNode(doc, frame, t, s, e, caption) {
  switch (t.type) {
    case 'heading': {
      const atx = /^ {0,3}#{1,6}[ \t]*/.exec(frame.lines[s]);
      const lines = atx ? [{ line: s, col: atx[0].length }] : linesAt(t.text, frame, s, e);
      const inline = new Inline(t.text, doc, lines);
      return { kind: 'h', token: t, inline, get key() { return 'h' + t.depth + ':' + keyOf(inline.atoms); }, get plain() { return plainOf(inline.numbered().atoms); } };
    }
    case 'paragraph': case 'text': {
      const img = captions.soleImageOf(Object.assign({}, t, { type: 'paragraph', tokens: t.tokens || [] }));
      if (img) {
        const picture = 'img:' + doc.assets.keyOf(doc.side, img.href);
        // Where the file could be read its address says nothing more.
        const at = picture === 'img:' + img.href ? '\u0001' + img.href : '';
        return { kind: 'fig', figure: 'image', ref: refOf(img.raw || t.raw.trim(), doc), token: Object.assign({}, t, { type: 'paragraph' }), picture, title: img.title || img.text || '', key: picture + '\u0001' + (img.title || '') + '\u0001' + img.text + at, plain: img.title || img.text || img.href };
      }
      const text = t.text.replace(/\s+$/, '');
      const inline = new Inline(text, doc, linesAt(text, frame, s, e));
      if (!inline.atoms.length) return null;
      return { kind: 'p', inline, caption, get key() { return 'p:' + keyOf(inline.atoms); }, get plain() { return plainOf(inline.numbered().atoms); } };
    }
    case 'footnoteDef': {
      const head = /^ {0,3}\[\^[^\]\s^]+\]:[ \t]?/.exec(frame.lines[s]);
      const lines = linesAt(t.text, frame, s, e);
      if (head) lines[0] = { line: s, col: head[0].length };
      const inline = new Inline(t.text, doc, lines);
      inline.hang = '    ';
      return { kind: 'fn', inline, head: t.label, key: 'fn:' + t.label + ':' + keyOf(inline.atoms), plain: plainOf(inline.atoms) };
    }
    case 'hr': return { kind: 'hr', key: 'hr', plain: '' };
    case 'html': {
      const src = t.raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<a\s+(?:id|name)\s*=\s*(?:"[^"]*"|'[^']*')\s*>\s*<\/a>/gi, '');
      if (!src.trim()) return null;
      return { kind: 'html', key: 'html:' + squash(src) + filesIn(doc, src), plain: squash(src.replace(/<[^>]*>/g, ' ')) };
    }
    case 'blockKatex': return { kind: 'fig', figure: 'math', key: 'math:' + squash(t.text), plain: t.text };
    case 'code': return codeNode(frame, t, s, e);
    case 'table': return tableNode(doc, frame, t, s);
    case 'frontMatter': return frontMatterNode(frame, t, s, e);
    case 'blockquote': {
      const lines = frame.lines.slice(s, e).map((l) => l.replace(/^ {0,3}>[ \t]?/, ''));
      const inner = new Frame(doc, lines, frame.base + s, true, frame.prefix + '> ', t.callout ? 1 : 0);
      const children = readFrame(doc, inner, t.tokens || [], false);
      return { kind: 'quote', callout: t.callout || null, frame: inner, children, ...sumOf('quote' + (t.callout || ''), children) };
    }
    case 'list': {
      const children = [];
      let at = s;
      // The items' lines stand in the list's own frame.
      for (const item of t.items) {
        const raw = item.raw.split('\n');
        const first = raw[0].trim();
        while (at < e && frame.lines[at].trim() !== first) at++;
        if (at >= e) return opaque(t, s, e, frame);
        const count = trimEndLines(item.raw).length;
        children.push(itemNode(doc, frame, item, at, Math.min(e, at + count)));
        at += count;
      }
      const mark = t.ordered ? 'ol' + (Number(t.start) || 0) : 'ul';
      const out = { kind: 'list', children, frame, ...sumOf(mark, children) };
      return out;
    }
    default: return opaque(t, s, e, frame);
  }
}
const opaque = (t, s, e, frame) => ({ kind: 'html', key: t.type + ':' + squash(frame.lines.slice(s, e).join('\n')), plain: squash(t.raw || '') });
function sumOf(kind, children) {
  return {
    get key() { return kind + '\u000e' + children.map((c) => c.key).join('\u000f') + '\u0010'; },
    get plain() { return children.map((c) => c.plain).join('\n'); },
  };
}

function itemNode(doc, frame, item, s, e) {
  const first = frame.lines[s];
  const m = /^([ \t]*(?:[-*+]|\d{1,9}[.)]))([ \t]*)/.exec(first) || [first, first, ''];
  const text = String(item.text).split('\n');
  const lines = frame.lines.slice(s, e).map((l, i) => (text[i] === undefined ? l.trim() && l.replace(/^[ \t]*/, '') : text[i]));
  const gap = m[2].length >= 1 && m[2].length <= 4 ? m[2].length : 1;
  const inner = new Frame(doc, lines, frame.base + s, true, frame.prefix + ' '.repeat(m[1].length + gap), 0);
  const children = readFrame(doc, inner, item.tokens || [], false);
  const sum = sumOf('item' + (item.task ? (item.checked ? '[x]' : '[ ]') : ''), children);
  const own = children[0] && children[0].kind === 'p' ? children[0].plain : '';
  const head = /^(.{1,30}?)[：:]/.exec(own);
  return { kind: 'item', token: item, s, e, root: frame.base + s, raw: frame.lines.slice(s, e).join('\n'), first, frame: inner, children, lead: [],
    head: head ? head[1] : null, get key() { return sum.key; }, get soft() { return softOf(sum.key); }, get plain() { return sum.plain; } };
}

function codeNode(frame, t, s, e) {
  const lang = String(t.lang || '').trim();
  const m = /^( {0,3})(`{3,}|~{3,})/.exec(frame.lines[s]);
  if (m && DIAGRAMS.has(lang)) {
    const figure = lang === 'graphviz' ? 'dot' : lang;
    const src = t.text.replace(/[ \t]+$/gm, '').trim();
    return { kind: 'fig', figure, key: figure + ':' + src, plain: src };
  }
  const fence = m ? { mark: m[2], indent: m[1] } : null;
  const codeAt = m ? s + 1 : s;
  const closed = m && e - 1 > s && new RegExp('^ {0,3}' + m[2][0] + '{' + m[2].length + ',}[ \\t]*$').test(frame.lines[e - 1]);
  const count = Math.max(0, (closed ? e - 1 : e) - codeAt);
  const given = t.text.split('\n');
  const code = Array.from({ length: count }, (x, i) => (given[i] === undefined ? '' : given[i]));
  return { kind: 'code', fence, open: !!fence && !closed, codeAt, code, key: 'code:' + lang + ':' + code.join('\n'), plain: code.join('\n') };
}

// A table's line cut at its pipes: [{ text, at }], as marked cuts it.
function cutRow(line) {
  const parts = [];
  let from = 0;
  for (let i = 0; i <= line.length; i++) {
    if (i < line.length && line[i] === '\\') { i++; continue; }
    if (i === line.length || line[i] === '|') { parts.push({ source: line.slice(from, i), from }); from = i + 1; }
  }
  if (parts.length && !parts[0].source.trim()) parts.shift();
  if (parts.length && !parts[parts.length - 1].source.trim()) parts.pop();
  return parts;
}
const unpipe = (s) => s.replace(/\\\|/g, '|');
function tableNode(doc, frame, t, s) {
  const align = t.align.map((a) => a || '');
  const read = (source) => {
    const plain = unpipe(source);
    const r = atomsOf(plain, doc);
    if (plain === source) return r;
    // Back to the offsets of the source, where a pipe in a cell is two characters.
    const at = [];
    for (let i = 0; i <= source.length; i++) { at.push(i); if (source[i] === '\\' && source[i + 1] === '|') i++; }
    for (const x of r.all) { x.s = at[x.s]; x.e = at[x.e]; }
    for (const c of new Set(r.all.flatMap((x) => x.marks))) { c.cs = at[c.cs]; c.ce = at[c.ce]; }
    return r;
  };
  const row = (cells, at, n) => {
    const line = frame.lines[s + at];
    const parts = cutRow(line);
    const out = cells.map((c, i) => {
      const p = parts[i];
      const text = p ? p.source.trim() : '';
      const col = p ? p.from + (text ? p.source.indexOf(text) : Math.min(1, p.source.length)) : null;
      const r = new Inline(text, doc, [{ line: s + at, col: col || 0 }], read);
      r.at = col;
      r.token = c;
      r.tokens = c.tokens;
      r.key = keyOf(r.atoms);
      r.soft = softOf(r.key);
      r.plain = plainOf(r.atoms);
      return r;
    });
    const join = (list, what) => list.map((i) => (out[i] ? out[i][what] : '')).join('\u0006');
    const every = out.map((c, i) => i);
    return { kind: 'row', cells: out, at, at2: n, source: parts.map((p) => p.source), head: out[0] && out[0].plain.trim() ? out[0].plain.trim() : null,
      key: join(every, 'key'), soft: join(every, 'soft'), plain: out.map((c) => c.plain).join(' '),
      keyOf: (list) => join(list, 'key'), softOf: (list) => join(list, 'soft') };
  };
  const rows = [row(t.header, 0, 0)].concat(t.rows.map((r, i) => row(r, i + 2, i + 1)));
  return { kind: 'table', rows, delim: cutRow(frame.lines[s + 1]).map((p) => p.source), key: 'table:' + align.join(',') + '\u0007' + rows.map((r) => r.key).join('\u0007'), plain: rows.map((r) => r.plain).join('\n') };
}

function frontMatterNode(frame, t, s, e) {
  const fm = t.frontMatter || parseFrontMatter(t.raw);
  const fields = [];
  for (let i = s + 1; i < e - 1; i++) {
    const line = frame.lines[i];
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) continue;
    if (/^[ \t]/.test(line) || /^-( |$)/.test(line)) { fields[fields.length - 1].e = i + 1; continue; }
    const key = line.slice(0, line.indexOf(':')).trim();
    fields.push({ key: key.toLowerCase(), label: FRONT_MATTER_LABELS[key.toLowerCase()] || key, s: i, e: i + 1 });
  }
  let n = 0;
  let titled = false;
  for (const f of fields) {
    if (f.key === 'title' && f.e === f.s + 1 && !titled) { titled = true; f.title = true; f.label = '標題'; f.value = fm.title || ''; f.nested = false; continue; }
    const x = fm.entries[n++] || { value: '', nested: false };
    f.value = x.value;
    f.nested = x.nested;
  }
  return { kind: 'fm', fields, key: 'fm:' + fields.map((f) => f.key + '=' + f.value).join('\u0006'), plain: fields.map((f) => f.value).join(' ') };
}

// ── numbers and ids ──

function numbersOf(doc) {
  const byLine = new Map();
  for (const x of doc.model.items) {
    byLine.set(x.line, x);
    if (x.capBlock !== undefined) byLine.set(x.capBlock, x);
  }
  const times = new Map();
  const idFor = (n) => {
    const text = n.inline.numbered().atoms.map((x) => (x.token && x.token.type === 'inlineKatex' ? x.token.text : x.plain)).join('');
    const base = numbering.slugBase(text);
    const count = times.get(base) || 0;
    times.set(base, count + 1);
    return count ? base + '-' + (count + 1) : base;
  };
  const walk = (nodes, root) => {
    for (const n of nodes) {
      if (n.kind === 'h') n.slug = idFor(n);
      const x = root && byLine.get(n.root);
      if (x && (n.kind === 'h' ? x.kind === 'sec' : x.kind !== 'sec') && (n.kind === 'h' || n.caption || x.capLine === undefined || n.kind === 'fig' || n.kind === 'table')) {
        if (n.kind === 'h' || n.caption) {
          if (x.num && x.capLine !== undefined) { n.own = { kind: x.kind, num: x.num }; n.inline.number(x.capLine, x.col, x.num); n.soft = softOf(n.key); }
        }
        // A picture whose title is its caption carries the number there.
        if (n.figure === 'image' && !n.caption && x.num && x.capLine !== undefined && n.title.includes(x.num)) n.own = { kind: x.kind, num: x.num, line: x.capLine, col: x.col };
        if (n.kind !== 'h' && x.num) n.label = (x.kind === 'fig' ? '圖 ' : '表 ') + x.num;
      }
      if (n.children) walk(n.children, false);
    }
  };
  walk(doc.nodes, true);
  settle(doc.nodes);
}
// The keys as they stay, worked out once.
function settle(nodes) {
  for (const n of nodes) {
    if (n.children) settle(n.children);
    for (const k of ['key', 'soft', 'plain']) Object.defineProperty(n, k, { value: n[k], enumerable: true, writable: true });
  }
}

module.exports = { noId, lexDocument, parseDocument, atomsOf, tidyLine, softOf, Inline };
