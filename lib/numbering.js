'use strict';
// Numbers of figures, tables and sections, and the links that name them
// (owner-approved preview, 2027-01-01). THE one place the rules live: the edit
// page asks it after every write (lib/editor/doc-state.js), `md2doc --check`
// and the renderer ask it too. Pure: lines in, single-line edits out, no DOM.
// docs/claude/numbering.md has the rules in words.
/* UMD: injected into the edit page as `window.md2docNumbering`, after marked
   and lib/captions.js. Interpolated raw into a <script> tag, so it must never
   contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('marked').marked, require('./captions.js'));
  else root.md2docNumbering = factory(root.marked, root.md2docCaptions);
})(typeof self !== 'undefined' ? self : this, function (marked, captions) {

// ── counting headings ──
// `list` is [{ depth, nums }], nums a heading's number as an array or null (an
// unnumbered heading does not count). Answers the number each place gives, as an
// array, null where it has none. The heading level `base` counts 1, 2, 3; a level
// below it hangs its own count on the number above. `first` is what the first
// heading counts from; `restart` starts the base level again below every heading
// above it (「1. 2.」 anew under each unnumbered chapter).
function countHeadings(list, o) {
  const base = o.base;
  let counters = (o.first || []).slice();
  return list.map((h) => {
    if (o.restart && h.depth < base) counters = [];
    if (!h.nums) return null;
    const level = h.depth - base;
    if (level < 0) return null;
    counters[level] = (counters[level] || 0) + 1;
    counters.length = level + 1;
    const out = [];
    for (let i = 0; i <= level; i++) out.push(counters[i] || 0);
    return out;
  });
}

// ── reading the document ──

const FENCE_LINE = /^(\s*(?:(?:>|[-*+]|\d{1,9}[.)])\s*)*)(`{3,}|~{3,})(.*)$/;
const blank = (s) => s.replace(/[^\n]/g, '\u0000');

// md2doc's inline formula rule (INLINE_MATH_RULE in lib/md2doc.js; a unit row
// compares the two).
const CJK = '[\\u2E80-\\u2FFF\\u3000-\\u303F\\u3040-\\u30FF\\u3100-\\u312F\\u3400-\\u4DBF\\u4E00-\\u9FFF\\uAC00-\\uD7AF\\uF900-\\uFAFF\\uFE30-\\uFE4F\\uFF00-\\uFFEF]';
const MATH = new RegExp('(^|[ \\n]|' + CJK + ')((\\${1,2})(?!\\$)(?:(?:\\\\.|[^\\\\\\n])*?(?:\\\\.|[^\\\\\\n\\$]))\\3(?=[\\s?!\\.,:？！。，：]|' + CJK + '|$))', 'g');

// `text` with everything that is not running text (code, formulas, comments,
// escaped characters) replaced by NULs, the same length, line for line.
function maskText(text) {
  let s = text;
  if (/`{3}|~{3}/.test(s)) {
    let open = null;
    s = s.split('\n').map((line) => {
      const m = FENCE_LINE.exec(line);
      if (open) {
        if (m && m[2][0] === open[0] && m[2].length >= open.length && !m[3].trim()) open = null;
        return blank(line);
      }
      if (m && !(m[2][0] === '`' && m[3].includes('`'))) { open = m[2]; return blank(line); }
      return line;
    }).join('\n');
  }
  if (s.includes('\\')) s = s.replace(/\\[!-/:-@[-`{-~]/g, '\u0000\u0000');
  if (s.includes('`')) s = s.replace(/(`+)(?!`)([\s\S]*?[^`])\1(?!`)/g, blank);
  if (s.includes('<!--')) s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, blank);
  if (s.includes('$')) s = s.replace(MATH, (m, pre, body) => pre + blank(body));
  return s;
}

// `$$` blocks and the front matter are not Markdown to md2doc; a plain lexer
// would read a heading or a table in them.
function hideForeign(lines) {
  let out = lines;
  const hide = (from, to) => {
    if (out === lines) out = lines.slice();
    for (let i = from; i <= to; i++) out[i] = 'x'.repeat(out[i].length);
  };
  if (/^---[ \t]*$/.test(lines[0] || '') && /^[^\s:#-][^:]*:(?:\s|$)/.test(lines[1] || '')) {
    for (let i = 1; i < lines.length; i++) if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[i])) { hide(0, i); if (i + 1 < lines.length && lines[i + 1].trim()) out[i] = ''; break; }
  }
  let fence = null;
  for (let i = 0; i < lines.length; i++) {
    const f = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i]);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null; continue; }
    if (f && !(f[1][0] === '`' && f[2].includes('`'))) { fence = f[1]; continue; }
    if (!/^\$\$[ \t]*$/.test(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length && !/^\$\$[ \t]*$/.test(lines[end])) end++;
    if (end < lines.length) { hide(i, end); i = end; }
  }
  return out;
}

// A lexer of its own, with none of the extensions a page installs on marked's
// shared registry, so node and the browser read the same. A link definition stays
// a paragraph: marked drops its lines, and every line has to be counted.
function lexerOf() {
  const tokenizer = new marked.Tokenizer();
  tokenizer.def = () => undefined;
  return new marked.Lexer({ gfm: true, breaks: false, pedantic: false, silent: true, tokenizer });
}

// The top-level blocks: [{ type, line, end, token }], lines 0-based, `end` exclusive.
function blocksOf(lines) {
  const lexer = lexerOf();
  const seen = hideForeign(lines);
  const src = seen.join('\n');
  const tokens = lexer.blockTokens(src, []);
  let at = 0;
  const out = [];
  for (const t of tokens) {
    // A paragraph's own text counts its lines; its raw can hold one more (blockmap.js, topLevelLineInfo()).
    const rows = t.type === 'paragraph' ? t.text.split('\n').length - 1 + (t.raw.endsWith('\n') ? 1 : 0) : t.raw.split('\n').length - 1;
    const own = t.type === 'paragraph' ? t.text.split('\n').length : t.raw.replace(/\n+$/, '').split('\n').length;
    out.push({ type: t.type, line: at, end: Math.min(lines.length, at + own), token: t });
    at += rows;
  }
  for (const b of out) {
    if (b.type !== 'paragraph') continue;
    b.token.tokens = b.token.text.includes('![') ? lexer.inlineTokens(b.token.text, []) : [{ type: 'text', raw: b.token.text }];
  }
  return { blocks: out, lexer, seen };
}

const ANCHOR = /<a\s+id\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')\s*>\s*<\/a>/g;
const LEAD = /^(\s*(?:<a\s+id\s*=\s*["'][^"'<>]*["']\s*>\s*<\/a>\s*)*)((?:[*_]{1,3})?)/;
// How a heading carries its number: what stands before it, the number, what
// stands behind it (kept as written).
const HEAD_FORMS = [
  /^()(\d+(?:\.\d+)*)([.．]?[ \t\u3000]+)(?=\S)/,
  /^()(\d+(?:\.\d+)*)(、[ \t\u3000]*)(?=\S)/,
  /^()(\d+(?:\.\d+)+)()(?=[\u4e00-\u9fff])/,
  /^(第[ \t]*)(\d+)([ \t]*[章節篇部][ \t\u3000：:、]*)/,
  /^((?:Chapter|Section)[ \t]+)(\d+(?:\.\d+)*)([.:]?(?:[ \t]+|$))/i,
];

const partsOf = (num) => String(num).split(/[^\d]+/).filter(Boolean).map(Number);
const sepsOf = (num) => String(num).match(/[^\d]+/g) || [];
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
// `nums` written the way `like` is.
function spell(nums, like) {
  const seps = sepsOf(like);
  return nums.map((n, i) => (i ? (seps.length === nums.length - 1 ? seps[i - 1] : i === nums.length - 1 && seps.length ? seps[seps.length - 1] : '.') : '') + n).join('');
}

const decode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };

// The words of a piece of Markdown, for the menu and for a readable id.
function plainOf(md) {
  return String(md).replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(`+)([\s\S]*?)\1/g, '$2').replace(/(\*{1,3}|_{2,3}|~~)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/[*_]{1,3}\s*$/, '').replace(/\\([!-/:-@[-`{-~])/g, '$1').trim();
}

// The id md2doc gives a heading (slugifyHeading() in lib/md2doc.js), and GitHub's.
function slugBase(text) {
  return String(text).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '') || 'section';
}
const githubBase = (text) => String(text).trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replace(/ /g, '-');

// Where a number stands in a link's text, or null: behind 圖 / 表 / 第 / Figure /
// Section …, before 節 / 章, alone, or before the target's own title.
const NUM = '\\d+(?:[.．\\-－–]\\d+)*';
const REF_FORMS = [
  new RegExp('((?:圖|表|第|章節|章|節|§|\\b(?:Figures?|Figs?\\.?|Tables?|Tab\\.?|Sections?|Sec\\.?|Chapters?|Ch\\.?))[ \\t\\u00a0\\u3000]*(?:[*_]{1,3})?)(' + NUM + ')', 'i'),
  new RegExp('(^|[^\\w.])(' + NUM + ')(?=[ \\t]*[章節])'),
  new RegExp('^([ \\t]*[*_]{0,3})(' + NUM + ')(?=[.．]?[ \\t]*[*_]{0,3}[ \\t]*$)'),
];
function numberIn(text, item) {
  for (const re of REF_FORMS) {
    const m = re.exec(text);
    if (m) return { at: m.index + m[1].length, num: m[2] };
  }
  const m = item && new RegExp('^([ \\t]*[*_]{0,3})(' + NUM + ')[.．、]?[ \\t\\u3000]*').exec(text);
  if (m && item.title && plainOf(text.slice(m[0].length)) === item.title) return { at: m[1].length, num: m[2] };
  return null;
}

// The links to a place in this file: `[text](#id)`, pictures not.
const LINK_END = /\]\([ \t]*(<?)#([^)\s>]*)>?(?:[ \t]+(?:"[^"]*"|'[^']*'))?[ \t]*\)/g;
function linksIn(masked, source, startLine, out) {
  if (!masked.includes('](')) return;
  LINK_END.lastIndex = 0;
  let row = 0;
  let rowAt = 0;
  for (let m = LINK_END.exec(masked); m; m = LINK_END.exec(masked)) {
    let depth = 1;
    let open = m.index - 1;
    for (; open >= 0; open--) {
      if (masked[open] === ']') depth++;
      else if (masked[open] === '[' && --depth === 0) break;
    }
    if (open < 0 || masked[open - 1] === '!') continue;
    for (let nl = masked.indexOf('\n', rowAt); nl !== -1 && nl < open; nl = masked.indexOf('\n', rowAt)) { row++; rowAt = nl + 1; }
    const label = masked.slice(open + 1, m.index);
    const href = source.slice(m.index, m.index + m[0].length);
    const idAt = m.index + href.indexOf('#') + 1;
    out.push({
      at: open, line: startLine + row, col: open - rowAt, label, text: source.slice(open + 1, m.index),
      id: decode(m[2]), written: m[2],
      // A label over two lines: where a place in it stands is worked out from the source.
      place: (k) => {
        const abs = open + 1 + k;
        const before = source.slice(0, abs);
        const nl = before.lastIndexOf('\n');
        return { line: startLine + before.split('\n').length - 1, col: abs - nl - 1 };
      },
      idPlace: () => {
        const before = source.slice(0, idAt);
        return { line: startLine + before.split('\n').length - 1, col: idAt - before.lastIndexOf('\n') - 1 };
      },
    });
  }
}

const cache = new WeakMap();

// The document as this module sees it. `lines` are its lines, without line endings.
//   items   figures, tables and headings in order: { kind: 'fig' | 'tab' | 'sec', line, num, nums, col, … }
//   refs    the links to a place in the file
//   ids     every id written in it: id → [{ line, col, raw }]
function read(lines) {
  const known = cache.get(lines);
  if (known) return known;
  const { blocks, lexer, seen: shown } = blocksOf(lines);
  const items = [];
  const refs = [];
  const ids = new Map();
  const noteId = (id, line, col, raw) => { if (!ids.has(id)) ids.set(id, []); ids.get(id).push({ line, col, raw }); };

  const plan = captions.planCaptions(blocks.map((b) => b.token));
  const byBlock = new Map(plan.all.map((x) => [x.index, x]));
  blocks.forEach((b, i) => {
    if (b.type === 'space' || b.type === 'hr') return;
    const text = shown.slice(b.line, b.end).join('\n');
    // Ids, wherever a reader's browser finds one.
    if (b.type !== 'code' && /\s(?:id|name)\s*=/.test(text)) {
      const seen = b.type === 'html' ? text.replace(/<!--[\s\S]*?(?:-->|$)/g, blank) : maskText(text);
      seen.split('\n').forEach((row, k) => {
        for (const tag of row.matchAll(/<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi)) {
          for (const m of tag[0].matchAll(/\s(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
            const id = m[1] || m[2] || m[3] || '';
            const whole = lines[b.line + k].slice(tag.index);
            ANCHOR.lastIndex = 0;
            const a = ANCHOR.exec(whole);
            noteId(id, b.line + k, tag.index, a && a.index === 0 ? a[0] : null);
          }
        }
      });
    }
    if (['paragraph', 'heading', 'table', 'list', 'blockquote'].includes(b.type) && text.includes('#')) {
      let masked = maskText(text);
      if (b.type === 'blockquote' || (b.type === 'list' && /\n(?: {4,}| *\t|[ \t>]*<)/.test(text))) masked = hideInnerCode(b.token, masked, text);
      linksIn(masked, text, b.line, refs);
    }
    const it = byBlock.get(i);
    if (it) items.push(figureItem(it, b, blocks, lines));
    if (b.type === 'heading') items.push(headingItem(b, lines, lexer));
  });
  const model = { lines, items, refs, ids };
  cache.set(lines, model);
  return model;
}

// Indented code and html blocks in a list or a quote: only the lexer knows which lines those are.
function hideInnerCode(token, masked, text) {
  const code = new Set();
  const bare = (l) => l.replace(/^[ \t>]+/, '').trim();
  const walk = (tokens) => (tokens || []).forEach((t) => {
    if ((t.type === 'code' && t.codeBlockStyle === 'indented') || (t.type === 'html' && t.block)) t.text.split('\n').forEach((l) => { if (bare(l)) code.add(bare(l)); });
    walk(t.items || t.tokens);
  });
  walk(token.items || token.tokens);
  if (!code.size) return masked;
  const rows = text.split('\n');
  return masked.split('\n').map((l, i) => (code.has(bare(rows[i])) ? blank(l) : l)).join('\n');
}

function figureItem(it, b, blocks, lines) {
  const item = { kind: it.kind, line: b.line, end: b.end, order: it.n, num: null, nums: null, title: '', anchorAt: null, id: null };
  const cap = it.caption === null ? null : blocks[it.caption];
  if (cap) {
    const line = lines[cap.line];
    const m = (it.kind === 'fig' ? captions.FIG_CAPTION_RE : captions.TABLE_CAPTION_RE).exec(line);
    if (m) {
      const n = new RegExp('(' + NUM + ')(\\s*[：:])$').exec(m[0]);
      const lead = LEAD.exec(line);
      item.capLine = cap.line;
      item.num = n[1];
      item.col = m[0].length - n[0].length;
      item.word = line.slice(lead[0].length, item.col);
      item.tail = n[2] + /^[*_]{0,3}([ \t\u3000]*)/.exec(line.slice(m[0].length))[1];
      const mark = /[*_]{1,3}(?=[^*_<>]*$)/.exec(m[0].slice(0, m[0].length - n[0].length)); // `**圖 2：** 狀態圖`: its other half is in the rest
      item.title = plainOf(mark ? line.slice(m[0].length).replace(mark[0], '') : line.slice(m[0].length));
      item.anchorAt = /^\s*/.exec(line)[0].length;
      item.id = idAt(lead[1]);
    }
  } else if (it.img && String(it.img.title || '').trim()) {
    // A picture whose own title is its caption (`![](a.png "圖 1：…")`): the
    // number is the document's, but no anchor can stand in a title.
    const m = new RegExp('^\\s*((?:圖|Figure)\\s*)(' + NUM + ')(\\s*[：:]\\s*)', 'i').exec(it.img.title);
    if (m) {
      for (let k = b.line; k < b.end; k++) {
        const at = lines[k].indexOf(it.img.title);
        if (at < 0) continue;
        item.capLine = k;
        item.num = m[2];
        item.col = at + m[0].indexOf(m[2]);
        item.word = m[1];
        item.tail = m[3];
        item.title = plainOf(it.img.title.slice(m[0].length));
        break;
      }
    }
  }
  if (item.num !== null) item.nums = partsOf(item.num);
  return item;
}

const idAt = (lead) => { ANCHOR.lastIndex = 0; const m = ANCHOR.exec(lead); return m ? m[1] || m[2] || null : null; };

function headingItem(b, lines, lexer) {
  const line = lines[b.line];
  const atx = /^( {0,3}#{1,6})(?=[ \t]|$)[ \t]*/.exec(line);
  const from = atx ? atx[0].length : /^\s*/.exec(line)[0].length;
  const lead = LEAD.exec(line.slice(from));
  const at = from + lead[0].length;
  const words = b.token.text.trim();
  const item = { kind: 'sec', line: b.line, end: b.end, capLine: b.line, depth: b.token.depth, num: null, nums: null,
    pre: '', post: '', col: at, anchorAt: from, id: idAt(lead[1]), title: '', empty: !words };
  const rest = line.slice(at);
  // `### Figure 3-1: title` is a heading, not a caption, and has no section number.
  for (const form of HEAD_FORMS) {
    const m = form.exec(rest);
    if (!m) continue;
    item.pre = m[1];
    item.num = m[2];
    item.nums = partsOf(m[2]);
    item.post = m[3];
    item.col = at + m[1].length;
    break;
  }
  const own = item.num === null ? line.slice(at) : line.slice(item.col + item.num.length + item.post.length);
  item.title = plainOf(own.replace(/[ \t]+#+[ \t]*$/, ''));
  item.shown = () => {
    const flat = (tokens) => tokens.map((t) => (t.type === 'html' ? '' : t.tokens && t.type !== 'image' ? flat(t.tokens) : t.text === undefined ? t.raw : t.text)).join('');
    if (item.shownText === undefined) item.shownText = flat(lexer.inlineTokens(b.token.text, []));
    return item.shownText;
  };
  return item;
}

// ── the style a document numbers in ──

const most = (list) => {
  const n = new Map();
  let best = null;
  for (const x of list) { n.set(x, (n.get(x) || 0) + 1); if (best === null || n.get(x) > n.get(best)) best = x; }
  return best;
};

// Headings: which level counts 1, 2, 3 (`base`), which levels carry numbers.
// Fewer than half of a level's headings with a number is no numbering:
// 「10 Gb Ethernet」 among plain titles is a title.
function headingStyle(items) {
  const heads = items.filter((h) => h.kind === 'sec' && !h.empty);
  const base = most(heads.filter((h) => h.nums && h.depth - h.nums.length + 1 >= 1).map((h) => h.depth - h.nums.length + 1));
  if (base === null) return null;
  const levels = new Set();
  for (let d = base; d <= 6; d++) {
    const at = heads.filter((h) => h.depth === d);
    const fit = at.filter((h) => h.nums && h.nums.length === d - base + 1);
    if (fit.length && fit.length * 2 >= at.length) levels.add(d);
  }
  if (!levels.size) return null;
  const style = { base, levels, first: [], restart: false };
  const firstOf = heads.find((h) => fits(h, style));
  const tops = heads.filter((h) => h.depth === base && fits(h, style));
  // A file that is one chapter of a book starts where its chapter does; a
  // document may begin at 0. Any other start is a gap.
  style.whole = !tops.length;
  if (!tops.length) style.first = firstOf.nums.slice(0, -1);
  else if (tops.length === 1 || tops[0].nums[0] === 0) style.first = [tops[0].nums[0] - 1];
  if (base > 1) {
    const plain = offOf(heads, style);
    const again = offOf(heads, Object.assign({}, style, { restart: true }));
    if (again < plain) style.restart = true;
  }
  return style;
}
const fits = (h, style) => !!h.nums && !h.empty && style.levels.has(h.depth) && h.nums.length === h.depth - style.base + 1;
const headingNumbers = (heads, style) => countHeadings(heads.map((h) => ({ depth: h.depth, nums: fits(h, style) ? h.nums : null })), style);
const offOf = (heads, style) => headingNumbers(heads, style).filter((n, i) => n && !same(n, heads[i].nums)).length;

// The numbers the headings of `items` should have, by item. `extra` are headings
// that get one though they have none.
function planHeadings(items, style, extra) {
  const out = new Map();
  if (!style) return out;
  const heads = items.filter((h) => h.kind === 'sec' && !h.empty);
  const withNew = heads.map((h) => (extra && extra.has(h) ? Object.assign({}, h, { nums: new Array(h.depth - style.base + 1).fill(0) }) : h));
  headingNumbers(withNew, style).forEach((n, i) => { if (n) out.set(heads[i], n); });
  return out;
}

// Captions of one kind: 「圖 1」 counts through, 「圖 3-1」 starts again at every
// chapter. `counts` says whether a figure with no caption takes a number too;
// `chapter` where the 3 comes from: the number of the heading above ('number'),
// its place when the headings have none ('place'), or the captions themselves ('written').
const STYLES = [];
for (const chapter of ['number', 'place', 'written']) for (const counts of ['all', 'captioned']) STYLES.push({ chapter, counts });
function captionStyle(items, kind, headNums, hs) {
  const own = items.filter((x) => x.kind === kind && x.nums);
  if (!own.length) return null;
  const depth = most(own.map((x) => x.nums.length));
  const like = (own.find((x) => x.nums.length === depth) || own[0]);
  let best = null;
  for (const s of STYLES) {
    if (depth === 1 && s.chapter !== 'number') continue;
    if (s.chapter === 'number' && depth > 1 && !hs) continue;
    const style = Object.assign({ depth, like: like.num, word: like.word, tail: like.tail }, s);
    const want = planCaptionNumbers(items, kind, style, headNums, hs);
    // One this way says nothing about is as bad as one it contradicts.
    const off = own.filter((x) => !same(want.get(x), x.nums)).length;
    if (!best || off < best.off) best = { style, off };
  }
  return best.style;
}
// The number of every figure (table) of `kind`, by item, captioned or not.
function planCaptionNumbers(items, kind, style, headNums, hs) {
  const out = new Map();
  const levels = style.depth - 1;
  // Before the first heading there is a chapter only in a file that is one itself.
  let chapter = levels && style.chapter === 'number' && hs && hs.whole && hs.first.length >= levels ? hs.first.slice(0, levels) : null;
  let at = '';
  let n = 0;
  const heads = items.filter((x) => x.kind === 'sec' && !x.empty);
  const top = heads.filter((h) => h.depth === 1).length > 1 ? 1 : 2;
  const place = [];
  for (const x of items) {
    if (x.kind === 'sec') {
      if (!levels || x.empty) continue;
      if (style.chapter === 'number') {
        const nums = headNums.get(x) || (x.nums && x.pre ? x.nums : null);
        if (nums) chapter = nums.slice(0, levels);
      } else if (style.chapter === 'place' && x.depth >= top && x.depth < top + levels) {
        place[x.depth - top] = (place[x.depth - top] || 0) + 1;
        place.length = x.depth - top + 1;
        chapter = place.slice();
      }
      continue;
    }
    if (x.kind !== kind) continue;
    if (levels && style.chapter === 'written' && x.nums && x.nums.length === style.depth) chapter = x.nums.slice(0, levels);
    if (levels && (!chapter || chapter.length !== levels)) { if (x.nums) out.set(x, null); continue; }
    const key = levels ? chapter.join('.') : '';
    if (key !== at) { at = key; n = 0; }
    out.set(x, (levels ? chapter : []).concat(n + 1));
    if (style.counts === 'all' || x.nums) n++;
  }
  return out;
}

// Everything about how `model` numbers, and the number each item should have.
function styleOf(model) {
  if (model.style) return model.style;
  const items = model.items;
  const sec = headingStyle(items);
  const written = new Map(items.filter((h) => h.kind === 'sec' && sec && fits(h, sec)).map((h) => [h, h.nums]));
  const style = { sec, fig: captionStyle(items, 'fig', written, sec), tab: captionStyle(items, 'tab', written, sec) };
  // The first caption of a kind follows the other kind's.
  model.style = style;
  return style;
}
const KINDS = ['fig', 'tab'];

// → Map item → its number (array) by `style`; `written` keeps the headings' own
// numbers for the chapters of the captions.
function wanted(items, style, extra, keepHeads) {
  const want = planHeadings(items, style.sec, extra);
  const heads = new Map();
  for (const h of items) {
    if (h.kind !== 'sec' || !want.has(h)) continue;
    heads.set(h, keepHeads && h.nums ? h.nums : want.get(h));
  }
  for (const kind of KINDS) if (style[kind]) for (const [x, n] of planCaptionNumbers(items, kind, style[kind], heads, style.sec)) want.set(x, n);
  return want;
}
const isOff = (want, x) => !!x.nums && !!want.get(x) && !same(want.get(x), x.nums);

// ── what a link leads to ──

function slugs(model, textOf) {
  const md = new Map();
  const gh = new Map();
  const times = new Map();
  const ghTimes = new Map();
  const take = (seen, base, sep) => { const n = seen.get(base) || 0; seen.set(base, n + 1); return n ? base + sep + (n + (sep === '-' && seen === times ? 1 : 0)) : base; };
  for (const h of model.items) {
    if (h.kind !== 'sec') continue;
    const text = textOf(h);
    md.set(h, take(times, slugBase(text.replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, '')), '-'));
    gh.set(h, take(ghTimes, githubBase(text.replace(/<[^>]*>/g, '')), '-'));
  }
  return { md, gh };
}
function targetsOf(model) {
  if (model.targets) return model.targets;
  const s = slugs(model, (h) => h.shown());
  const byId = new Map();
  const bySlug = new Map();
  for (const [h, slug] of s.gh) if (!bySlug.has(slug)) bySlug.set(slug, { item: h, set: 'gh' });
  for (const [h, slug] of s.md) bySlug.set(slug, { item: h, set: 'md' });
  for (const [id, places] of model.ids) {
    const p = places[0];
    // An anchor names the item on whose line it stands, or the one right below it.
    const item = model.items.find((x) => x.capLine === p.line || (x.id === id && x.capLine !== undefined)) || null;
    byId.set(id, item);
  }
  model.targets = { byId, bySlug, slugs: s };
  return model.targets;
}
const PAGE_IDS = /^(?:|top)$/i;
function resolve(model, id) {
  const t = targetsOf(model);
  if (t.byId.has(id)) return { item: t.byId.get(id), slug: null };
  const hit = t.bySlug.get(id);
  return hit ? { item: hit.item, slug: hit.set } : null;
}
// The links whose target is not in the file.
const deadRefs = (model) => model.refs.filter((r) => !PAGE_IDS.test(r.id) && !resolve(model, r.id));

// ── edits ──

// Splices on single lines, worked into [{ line, before, after }] (0-based lines).
function createEdits(lines) {
  const by = new Map();
  return {
    add(line, col, remove, text) { if (!by.has(line)) by.set(line, []); by.get(line).push({ col, remove, text }); },
    list() {
      return [...by.keys()].sort((a, b) => a - b).map((line) => {
        let s = lines[line];
        const cuts = by.get(line).sort((a, b) => b.col - a.col || b.remove - a.remove);
        for (const c of cuts) s = s.slice(0, c.col) + c.text + s.slice(c.col + c.remove);
        return { line, before: lines[line], after: s, cuts: cuts.slice().reverse() };
      }).filter((e) => e.before !== e.after);
    },
  };
}
function applyEdits(lines, edits) {
  if (!edits.length) return lines;
  const out = lines.slice();
  for (const e of edits) out[e.line] = e.after;
  return out;
}

const keyOf = (x) => x.kind + (x.depth || '') + '\u0000' + x.title;
const styleOfNew = (style, like) => spell(like, style.like);

// The links in `model` brought to the numbers of `final` (item → text of its
// number), as `may(ref, resolved)` allows. Answers how many are left wrong.
function followRefs(model, final, edits, may) {
  let left = 0;
  let done = 0;
  for (const r of model.refs) {
    const to = resolve(model, r.id);
    if (!to || !to.item) continue;
    const num = final.get(to.item) || to.item.num;
    const has = num && numberIn(r.label, to.item);
    if (has && !same(partsOf(has.num), partsOf(num))) {
      if (may(has, to)) {
        const p = r.place(has.at);
        edits.add(p.line, p.col, has.num.length, spell(partsOf(num), sepsOf(has.num).length === partsOf(num).length - 1 ? has.num : num));
        done++;
      } else left++;
    }
  }
  return { left, done };
}
// A link by a heading's own name (`#2-控制`) goes on leading there when the number in the name moves.
function followSlugs(model, edited, edits) {
  const named = model.refs.filter((r) => { const to = resolve(model, r.id); return to && to.slug; });
  if (!named.length) return;
  const after = slugs(model, (h) => (edited.has(h) ? edited.get(h) : h.shown()));
  for (const r of named) {
    const to = resolve(model, r.id);
    const slug = after[to.slug].get(to.item);
    if (slug === r.id) continue;
    const p = r.idPlace();
    edits.add(p.line, p.col, r.written.length, slug);
  }
}

function writeNumbers(model, want, may, edits, extra) {
  const final = new Map();
  const headTexts = new Map();
  const moved = [];
  for (const x of model.items) {
    if (extra && extra.has(x)) {
      const like = extra.get(x);
      const n = want.get(x);
      if (!n) continue;
      const num = spell(n, '');
      edits.add(x.line, x.col, 0, like.pre + num + like.post);
      final.set(x, num);
      headTexts.set(x, like.pre + num + like.post + x.shown());
      continue;
    }
    if (!isOff(want, x) || !may(x)) continue;
    const num = spell(want.get(x), x.nums.length === want.get(x).length ? x.num : (x.kind === 'sec' ? '' : model.style && model.style[x.kind] ? model.style[x.kind].like : ''));
    edits.add(x.capLine, x.col, x.num.length, num);
    final.set(x, num);
    if (x.kind === 'sec') { const t = x.shown(); const at = t.indexOf(x.num); headTexts.set(x, at < 0 ? t : t.slice(0, at) + num + t.slice(at + x.num.length)); }
    moved.push(x);
  }
  return { final, headTexts, moved };
}

// ── the questions ──

// What is wrong with the numbers of `lines` as they stand, and nothing changed:
//   stale  how many numbers 更新編號 would write; dead: the links with no target.
function look(lines) {
  const model = read(lines);
  if (model.look) return model.look;
  const all = updateAll(lines);
  model.look = { stale: all.changed, dead: deadRefs(model) };
  return model.look;
}

// The same, told one by one for `--check`: the first number of each kind that is off (`more` after it),
// and the references that name another number than their target carries.
function faults(lines) {
  const model = read(lines);
  const want = wanted(model.items, styleOf(model), null, false);
  const out = [];
  for (const kind of ['fig', 'tab', 'sec']) {
    const off = model.items.filter((x) => x.kind === kind && isOff(want, x));
    if (off.length) out.push({ kind, line: off[0].capLine, num: off[0].num, want: spell(want.get(off[0]), off[0].num), more: off.length - 1 });
  }
  for (const r of model.refs) {
    const to = resolve(model, r.id);
    const has = to && to.item && to.item.num && numberIn(r.label, to.item);
    if (has && !same(partsOf(has.num), partsOf(to.item.num))) out.push({ ref: r.text.replace(/\s+/g, ' '), id: r.id, line: r.line, num: has.num, want: to.item.num });
  }
  return out;
}

// 更新編號: every number in the document as its style wants it.
function updateAll(lines) {
  const model = read(lines);
  const style = styleOf(model);
  const want = wanted(model.items, style, null, false);
  const edits = createEdits(lines);
  const w = writeNumbers(model, want, () => true, edits, null);
  const r = followRefs(model, w.final, edits, () => true);
  followSlugs(model, w.headTexts, edits);
  const list = edits.list();
  return { edits: list, changed: w.moved.length + r.done };
}

// A write is over: `before` the lines it began with, `after` what it wrote.
//   o.op       { startLine, endLine, before, after } of the write (1-based), which says what of `after` is new
//   o.pending  Map id → 0-based line in `after` of the target that id is promised to (the @ menu)
// → { edits, changed, lost, stale, dead }: the line edits that belong to the same step, how many numbers
// moved, whether a link lost its target in it, and what is left as look() counts it.
function settle(before, after, o) {
  const opts = o || {};
  const was = read(before);
  let model = read(after);
  const first = createEdits(after);

  // A copy does not keep the id: the one that was there does.
  for (const [id, places] of model.ids) {
    const had = (was.ids.get(id) || []).length;
    if (places.length < 2 || places.length <= had) continue;
    const op = opts.op;
    const isNew = (p) => !!op && p.line >= op.startLine - 1 && p.line < op.startLine - 1 + op.after.length;
    let keep = places.find((p) => !isNew(p)) || places[0];
    let extra = places.length - Math.max(1, had);
    for (const p of places.slice().reverse()) {
      if (p === keep || !p.raw || !extra) continue;
      extra--;
      const row = after[p.line];
      if (row.replace(p.raw, '').trim()) {
        const gap = /^[ \t]*/.exec(row.slice(p.col + p.raw.length))[0];
        first.add(p.line, p.col, p.raw.length + (p.raw.length && gap && p.col === 0 ? gap.length : 0), '');
      } else first.add(p.line, p.col, p.raw.length, p.raw.replace(id, freeId(id, model.ids)));
    }
  }
  // The anchor a link from the @ menu was promised.
  if (opts.pending) {
    for (const [id, line] of opts.pending) {
      if (model.ids.has(id) || !model.refs.some((r) => r.id === id)) continue;
      const item = model.items.find((x) => x.anchorAt !== null && x.capLine === line);
      if (item && !item.id) first.add(line, item.anchorAt, 0, '<a id="' + id + '"></a>');
    }
  }
  const prepared = first.list();
  const base = applyEdits(after, prepared);
  if (prepared.length) model = read(base);

  const edits = createEdits(base);
  let changed = 0;
  if (was.items.length || model.items.length) {
    const wasStyle = styleOf(was);
    const own = styleOf(model);
    const style = { sec: wasStyle.sec || own.sec, fig: wasStyle.fig || own.fig, tab: wasStyle.tab || own.tab };
    model.style = style;
    const wasWant = wanted(was.items, wasStyle, null, true);
    const frozen = {};
    for (const kind of ['fig', 'tab', 'sec']) {
      const mine = was.items.filter((x) => x.kind === kind);
      // Wrong before: the author's business until they ask. No number before: nothing to follow.
      frozen[kind] = !wasStyle[kind] || mine.some((x) => isOff(wasWant, x));
    }
    if (typedInPlace(was.items, model.items)) frozen.fig = frozen.tab = frozen.sec = true;

    const known = new Map();
    for (const x of was.items) known.set(keyOf(x), (known.get(keyOf(x)) || 0) + 1);
    const fresh = new Set();
    for (const x of model.items) { const k = keyOf(x); if (known.get(k)) known.set(k, known.get(k) - 1); else fresh.add(x); }

    const extra = new Map();
    if (!frozen.sec) {
      for (const h of model.items) {
        if (h.kind !== 'sec' || h.nums || h.empty || !fresh.has(h) || !style.sec.levels.has(h.depth)) continue;
        const others = model.items.filter((x) => x.kind === 'sec' && x.depth === h.depth && !x.empty && !fresh.has(x));
        if (!others.length || !others.every((x) => fits(x, style.sec))) continue;
        const at = model.items.indexOf(h);
        const like = others.filter((x) => model.items.indexOf(x) < at).pop() || others[0];
        extra.set(h, like);
      }
    }
    const want = wanted(model.items, style, extra, frozen.sec);
    const w = writeNumbers(model, want, (x) => !frozen[x.kind], edits, extra);
    const r = followRefs(model, w.final, edits, (has, to) => {
      const old = resolveSame(was, to.item, fresh);
      const num = old ? old.num : to.item.num;
      return !!num && same(partsOf(has.num), partsOf(num));
    });
    followSlugs(model, w.headTexts, edits);
    changed = w.moved.filter((x) => !fresh.has(x)).length + r.done;
    model.style = null;
  }
  const second = edits.list();
  const lines = applyEdits(base, second);
  const out = merge(after, prepared, second);
  const now = look(lines);
  const wasDead = new Set(deadRefs(was).map((r) => r.id));
  // Something was put in, taken out or moved: whose numbers are wrong is worth saying again.
  const moved = was.items.length !== model.items.length || !typedInPlace(was.items, model.items);
  return { edits: out, lines, changed, moved, lost: now.dead.some((r) => !wasDead.has(r.id)), stale: now.stale, dead: now.dead.length };
}
// The item of `was` that `item` is, when it was there: by its id, else by its place among the same titles.
function resolveSame(was, item, fresh) {
  if (item.id && was.ids.has(item.id)) { const t = targetsOf(was).byId.get(item.id); if (t) return t; }
  if (fresh.has(item)) return null;
  const twins = was.items.filter((x) => keyOf(x) === keyOf(item));
  return twins.length === 1 ? twins[0] : twins.find((x) => x.num === item.num) || twins[0] || null;
}
function merge(lines, a, b) {
  if (!b.length) return a;
  const by = new Map(a.map((e) => [e.line, e]));
  for (const e of b) {
    const first = by.get(e.line);
    by.set(e.line, first ? { line: e.line, before: lines[e.line], after: e.after, cuts: first.cuts.concat(e.cuts), steps: [first.cuts, e.cuts] } : e);
  }
  return [...by.values()].sort((x, y) => x.line - y.line).filter((e) => e.before !== e.after);
}
// Same figures, tables and headings in the same order, at most one of them with
// another title or number: words typed in it. Not something put in, taken out or moved.
function typedInPlace(a, b) {
  if (a.length !== b.length) return false;
  let differ = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i].kind !== b[i].kind || a[i].depth !== b[i].depth || a[i].empty !== b[i].empty) return false;
    // A caption given to a figure, or taken from it, is a number put in or taken out.
    if (a[i].kind !== 'sec' && !a[i].nums !== !b[i].nums) return false;
    if (a[i].title !== b[i].title || a[i].num !== b[i].num) differ++;
  }
  return differ <= 1;
}

// ── the menu of targets, and new ids ──

const freeId = (id, ids) => { let n = 2; while (ids.has(id + '-' + n)) n++; return id + '-' + n; };
const PREFIX = { fig: 'fig-', tab: 'tbl-', sec: 'sec-' };
function newId(kind, title, taken) {
  let s = slugBase(title);
  if (s === 'section' && !/section/i.test(title)) s = kind === 'fig' ? 'figure' : kind === 'tab' ? 'table' : 'section';
  if (s.length > 40) s = Array.from(s).slice(0, 40).join('').replace(/-+$/, '');
  const id = PREFIX[kind] + s;
  return taken.has(id) ? freeId(id, taken) : id;
}
// The id of targets()'s `target`: its own, or a new one no anchor, heading or `also` has.
function idFor(lines, target, also) {
  if (target.id) return target.id;
  const model = read(lines);
  const s = targetsOf(model).slugs;
  return newId(target.kind, target.title, new Set([...model.ids.keys(), ...s.gh.values(), ...s.md.values(), ...(also || [])]));
}
// What a link to `item` reads, without a word of its own: 圖 2, 表 1, 第 2.1 節.
function labelOf(item) {
  if (item.kind !== 'sec') return (item.word + item.num).replace(/\s+/g, ' ').trim();
  if (!item.num) return item.title;
  return item.pre && /第/.test(item.pre) ? (item.pre + item.num + item.post.replace(/[ \t\u3000：:、]+$/, '')).trim() : /[A-Za-z]/.test(item.pre) ? (item.pre + item.num).trim() : '第 ' + item.num + ' 節';
}
// Every figure, table and heading a link can name, in document order:
// { kind, line (0-based, of its caption), label, title, id (null: none yet) }.
function targets(lines) {
  const model = read(lines);
  return model.items.filter((x) => x.anchorAt !== null && (x.kind === 'sec' ? !x.empty : x.num !== null))
    .map((x) => ({ kind: x.kind, line: x.capLine, depth: x.depth, label: labelOf(x), title: x.title, id: x.id }));
}
// What the id `id` leads to, as targets() names it, or null: nothing, or a place that is none of these.
function targetOf(lines, id) {
  const model = read(lines);
  const to = PAGE_IDS.test(id) ? null : resolve(model, id);
  const x = to && to.item;
  if (!x) return null;
  const captioned = x.kind === 'sec' || x.num;
  return { kind: x.kind, line: x.kind === 'sec' ? x.capLine : x.line, capLine: x.capLine, depth: x.depth, label: captioned ? labelOf(x) : '', title: x.title, id };
}
// Per kind, in document order: what a new caption of each figure (table) begins with (「圖 3-2：」).
function prefixes(lines) {
  const model = read(lines);
  const style = styleOf(model);
  const out = { fig: [], tab: [] };
  const plans = {};
  const heads = new Map(model.items.filter((h) => h.kind === 'sec' && style.sec && fits(h, style.sec)).map((h) => [h, h.nums]));
  for (const kind of KINDS) {
    const other = style[kind === 'fig' ? 'tab' : 'fig'];
    const words = kind === 'fig' ? ['圖 ', 'Figure '] : ['表 ', 'Table '];
    const s = style[kind] || (other
      ? Object.assign({}, other, { counts: 'all', word: /[A-Za-z]/.test(other.word) ? words[1] : words[0] })
      : { depth: 1, chapter: 'number', counts: 'all', like: '1', word: words[0], tail: '：' });
    plans[kind] = { s, want: planCaptionNumbers(model.items, kind, s, heads, style.sec) };
  }
  for (const x of model.items) {
    if (x.kind === 'sec') continue;
    const { s, want } = plans[x.kind];
    const n = want.get(x) || [x.order];
    const num = styleOfNew(s, n);
    out[x.kind].push({ num, prefix: s.word.replace(/^[*_]+/, '') + num + s.tail });
  }
  return out;
}

return { countHeadings, read: (lines) => read(lines), look, faults, updateAll, settle, applyEdits, targets, targetOf, prefixes, newId, idFor, slugBase, numberIn, deadRefs: (lines) => deadRefs(read(lines)), MATH };
});
