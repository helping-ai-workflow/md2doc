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
  // Left to right, whichever comes first: a backslash in a code span is a character (`C:\\`).
  if (/[`\\]/.test(s)) s = s.replace(/\\[!-/:-@[-`{-~]|(`+)(?!`)(?:([\s\S]*?[^`])\1(?!`))?/g, (m, ticks, code) => (ticks && code === undefined ? m : blank(m)));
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

const ANCHOR = /<a\s+(?:id|name)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')\s*>\s*<\/a>/g;
const LEAD = /^(\s*(?:<a\s+(?:id|name)\s*=\s*["'][^"'<>]*["']\s*>\s*<\/a>\s*)*)((?:[*_]{1,3})?)/;
// Nothing to see: anchors (or other empty tags) and comments alone.
const bare = (text) => !text.replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, '').trim() && /<[a-zA-Z]/.test(text) && !/<(?:img|svg|video|iframe|hr|br|input|table)\b/i.test(text);
// How a heading carries its number: what stands before it, the number, what
// stands behind it (kept as written).
const HEAD_FORMS = [
  /^()(\d+(?:\.\d+)*)([.．]?[ \t\u3000]+)(?=\S)/,
  /^()(\d+(?:\.\d+)*)(、[ \t\u3000]*)(?=\S)/,
  /^()(\d+(?:\.\d+)+)()(?=[\u4e00-\u9fff])/,
  /^(第[ \t]*)(\d+)([ \t]*[章節篇部][ \t\u3000：:、]*)/,
  /^((?:Chapter|Section)[ \t]+)(\d+(?:\.\d+)*)([.:]?(?:[ \t]+|$))/i,
];

// A number in front of one of these is an amount: 「10 Gb Ethernet」, 「3.3 V 電源」, `8 bit`.
const UNIT = /^(?:[munk\u00b5\u03bc]?V|[munp\u00b5\u03bc]?A|[munkMG\u00b5\u03bc]?W|[mkMGT]?Hz|[fpnum\u00b5\u03bc]F|[num\u00b5\u03bc]H|[fpnum\u00b5\u03bc]s|[pnumck\u00b5\u03bc]m|[kKMGT]?(?:bps|b\/s|B\/s)|[kKMGT]i?[bB](?:ps|\/s)?|[kKMGT]?bits?(?:\/s)?|[kKMGT]?[bB]ytes?(?:\/s)?|[MG]T\/s|[\d.]*[GM]?BASE-\w+|G|Gigabits?|Gen|LSBs?|cycles?|percent|[kMG]?(?:Bd|baud)|dB[a-zA-Z]{0,2}|[kM]?(?:\u03a9|\u2126|ohms?)|\u00b0C|\u2103|%)(?![A-Za-z0-9])/;

// The same of 3.1 only, since 「2 版本說明」 is a chapter: 「2.5 倍加速」, 「2.0 版」, 「1.2.3 版修正」. `soft`: a title
// where it is the very number due (「2.2 倍頻器」, `2.2 UI layout`).
const UNIT_SOFT = /^(?:UI(?![A-Za-z0-9])|吋|聲道|次(?![要序級元系])|倍|(?:毫|微|奈)?秒(?!級)|版(?![面圖權型塊本])|度(?!量)|(?:毫|微|千)?(?:伏特|安培|瓦特)|(?:千|兆|吉)?赫茲?|(?:公|毫)[分釐米克]|位元)/;
// `802.11 無線`, `10.0.0.1`: no section is numbered so.
const NO_SECTION = /^\d{3,}\.|\.0\.\d/;

const partsOf = (num) => String(num).split(/[^\d]+/).filter(Boolean).map(Number);
const sepsOf = (num) => String(num).match(/[^\d]+/g) || [];
const same = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
// `nums` written the way `like` is; `pad` the width of each part in a document that writes 01, 02.
function spell(nums, like, pad) {
  const seps = sepsOf(like);
  const parts = String(like).split(/[^\d]+/).filter(Boolean);
  const wide = (i) => Math.max((pad && pad[i]) || 0, parts.length === nums.length && /^0\d/.test(parts[i]) ? parts[i].length : 0);
  return nums.map((n, i) => (i ? (seps.length === nums.length - 1 ? seps[i - 1] : i === nums.length - 1 && seps.length ? seps[seps.length - 1] : '.') : '') + String(n).padStart(wide(i), '0')).join('');
}
// The widths `nums` (texts) are padded to, part by part.
function padOf(nums) {
  const pad = [];
  for (const num of nums) String(num).split(/[^\d]+/).filter(Boolean).forEach((p, i) => { if (/^0\d/.test(p)) pad[i] = Math.max(pad[i] || 0, p.length); });
  return pad;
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

// The number a link's text names its target `item` by, whose number is (was) `num`: { at, num, sure }, or null.
// Only a number that can be nothing else: the only one behind the word of the target's own kind (圖, 表, 第 … 節), as
// deep as the target's, or one in front of the target's own title. A number alone
// is taken for one (`sure` false) only when it is the target's: `[2024](#2-版本)` is a year.
const NUM = '\\d+(?:[.．\\-－–]\\d+)*';
const GAP = '[ \\t\\u00a0\\u3000]*(?:[*_]{1,3})?[ \\t]*';
const REF_WORDS = new RegExp('(圖' + GAP + '|\\b(?:Figures?|Figs?\\.?)' + GAP + ')(' + NUM + ')|(表' + GAP + '|\\b(?:Tables?|Tab\\.?)' + GAP + ')(' + NUM + ')|' +
  '((?:章節|章|節|§|\\b(?:Sections?|Sec\\.?|Chapters?|Ch\\.?))' + GAP + ')(' + NUM + ')|((?:第[ \\t]*)?(?:[*_]{1,3})?)(?<![\\w.])(' + NUM + ')(?=[ \\t]*[章節篇部])', 'gi');
const ALONE = new RegExp('^([ \\t]*[*_]{0,3})(' + NUM + ')[.．]?[ \\t]*[*_]{0,3}[ \\t]*$');
const TITLED = new RegExp('^([ \\t]*[*_]{0,3})(' + NUM + ')[.．、]?[ \\t\\u3000]*');
function numberIn(text, item, num) {
  const deep = partsOf(num).length;
  const alone = ALONE.exec(text);
  if (alone) return same(partsOf(alone[2]), partsOf(num)) ? { at: alone[1].length, num: alone[2], sure: false } : null;
  const titled = TITLED.exec(text);
  if (titled && item.title && partsOf(titled[2]).length === deep && plainOf(text.slice(titled[0].length)) === item.title) return { at: titled[1].length, num: titled[2], sure: true };
  let mine = null;
  let own = 0;
  REF_WORDS.lastIndex = 0;
  let rest = '';
  let from = 0;
  for (let m = REF_WORDS.exec(text); m; m = REF_WORDS.exec(text)) {
    const k = m[2] ? 1 : m[4] ? 3 : m[6] ? 5 : 7;
    const front = text.slice(from, m.index); // since the last one: 「圖 1 與表 1」 are two things, not one of several
    rest += front + ' ';
    from = m.index + m[0].length;
    if ((k === 1 ? 'fig' : k === 3 ? 'tab' : 'sec') !== item.kind) continue;
    own++;
    mine = { at: m.index + m[k].length, num: m[k + 1], sure: true, front, english: /^[a-z§]/i.test(m[0]) };
  }
  if (own !== 1 || partsOf(mine.num).length !== deep) return null;
  const { front } = mine;
  const behind = text.slice(mine.at + mine.num.length);
  // 圖 1a, a place in another work ("Section 1 of RFC 793", "802.3 Section 1"), one of several (「圖 1 至 3」, 「圖 1、2」).
  if (/^(?:[A-Za-z]|[*_ \t]+(?:of|in|from)\b)/.test(behind)) return null;
  if (item.kind === 'sec' && (/\b(?:RFC|IEEE|ISO|IEC|ITU|ANSI|JEDEC|JESD|MIPI|PCIe|USB)\b[^,，。；;]*\d/i.test(front) || (mine.english && /\d[\w.]*[,，]?[ \t]*$/.test(front)))) return null;
  if (MORE_BEHIND.test(behind) || MORE_BEFORE.test(front)) return null;
  // Another number in it says nothing when this one is the target's (「圖 1：rx0 波形」); when it is not, it may be the one meant.
  rest = plainOf(rest + text.slice(from));
  if (item.title) rest = rest.replace(item.title, '');
  return same(partsOf(mine.num), partsOf(num)) || !/\d/.test(rest) ? mine : null;
}
const RANGE = '(?:至|到|~|～|-|－|–|—|to\\b|through\\b|與|和|及|或|跟|and\\b|or\\b|&|/|、)';
const MORE_BEHIND = new RegExp('^[ \\t]*[章節篇部]?[ \\t]*(?:' + RANGE + '[ \\t]*(?:第[ \\t]*)?\\d|[,，][ \\t]*\\d+(?:[.\\-]\\d+)*(?![\\d.]*[ \\t]*(?!and\\b|or\\b|to\\b)[A-Za-z]))', 'i');
const MORE_BEFORE = new RegExp('\\d[ \\t]*(?:' + RANGE + '|[,，])[ \\t]*(?:第[ \\t]*)?$', 'i');

// The links to a place in this file: `[text](#id)`, pictures not, and `[text][name]` with its `[name]: #id`.
// (`[text][]` and `[text]` alone are found by their text, so it cannot change: they are not read.)
const DEF_LINK_END = /\]\[([^\[\]\n]+)\]/g;
const DEF = /^( {0,3}\[([^\[\]]+)\]:[ \t]*<?#)([^\s>]*)/;
const defKey = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const LINK_END = /\]\([ \t]*(<?)#([^)\s>]*)>?(?:[ \t]+(?:"[^"]*"|'[^']*'))?[ \t]*\)/g;
function linksIn(masked, source, startLine, out, defs) {
  const here = !defs ? null : (m) => defs.get(defKey(m[1] || ''));
  const end = defs ? DEF_LINK_END : LINK_END;
  if (!masked.includes(defs ? '][' : '](')) return;
  end.lastIndex = 0;
  let row = 0;
  let rowAt = 0;
  for (let m = end.exec(masked); m; m = end.exec(masked)) {
    const def = here && here(m);
    if (here && !def) continue;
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
      id: def ? def.id : decode(m[2]), written: def ? def.written : m[2],
      // A label over two lines: where a place in it stands is worked out from the source.
      place: (k) => {
        const abs = open + 1 + k;
        const before = source.slice(0, abs);
        const nl = before.lastIndexOf('\n');
        return { line: startLine + before.split('\n').length - 1, col: abs - nl - 1 };
      },
      idPlace: () => {
        if (def) return { line: def.line, col: def.col };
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
  if (!cache.has(lines)) { const model = parse(lines); numberHeadings(model); cache.set(lines, model); }
  return cache.get(lines);
}
function parse(lines) {
  const { blocks, lexer, seen: shown } = blocksOf(lines);
  const items = [];
  const refs = [];
  const ids = new Map();
  const noteId = (id, line, col, raw) => { if (!ids.has(id)) ids.set(id, []); ids.get(id).push({ line, col, raw }); };

  const figures = captions.planCaptions(blocks.map((b) => b.token)).all;
  const placed = placeOf(blocks, figures);
  const byBlock = new Map(figures.map((x) => [x.index, x]));
  const captionBlocks = new Set(figures.map((x) => x.caption));
  const loose = { fig: [], tab: [] }; // numbers of what looks like a caption and belongs to no figure md2doc knows
  const heads = [];                   // every heading the page gives an id, in order, those in lists and quotes too
  const holders = [];                 // [block of anchors alone, its lines]
  const defs = new Map();
  const notes = { said: new Set(), here: new Set() };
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
      b.masked = masked;
      if (b.type === 'paragraph') {
        masked.split('\n').forEach((row, k) => {
          const d = DEF.exec(row);
          if (d && !defs.has(defKey(d[2]))) defs.set(defKey(d[2]), { id: decode(d[3]), written: d[3], line: b.line + k, col: d[1].length });
        });
      }
    }
    if (b.type !== 'code' && text.includes('[^')) {
      for (const m of maskText(text).matchAll(/(^ {0,3}|)\[\^([^\]\s^]+)\](:?)/gm)) (m[3] && (m[1] || !m.index || m.input[m.index - 1] === '\n') ? notes.here : notes.said).add(m[2]);
    }
    if (b.type !== 'heading' && bare(text)) { holders.push(i); return; }
    if (b.type !== 'code' && b.type !== 'table' && !captionBlocks.has(i)) {
      const m = LOOSE.exec(text);
      if (m) loose[m[1] ? 'fig' : 'tab'].push(partsOf(m[3]));
    }
    if (b.type === 'list' || b.type === 'blockquote') innerHeadings(b.token, lexer, heads);
    const it = byBlock.get(i);
    if (it) items.push(figureItem(it, b, blocks, lines));
    if (b.type === 'heading') { const h = headingItem(b, lines, lexer); items.push(h); heads.push(h); }
  });
  if (defs.size) {
    for (const b of blocks) if (!['code', 'html', 'space'].includes(b.type)) {
      const text = shown.slice(b.line, b.end).join('\n');
      if (text.includes('][')) linksIn(b.masked || maskText(text), text, b.line, refs, defs);
    }
    refs.sort((a, b) => a.line - b.line || a.col - b.col);
  }
  // Where an anchor's own line names what stands below it: a figure, a table, their caption, a heading.
  const above = new Map();
  for (const i of holders) {
    let k = i + 1;
    while (k < blocks.length && (blocks[k].type === 'space' || holders.includes(k))) k++;
    const at = blocks[k];
    const item = at && items.find((x) => x.line === at.line || x.capBlock === at.line);
    if (!item) continue;
    for (let l = blocks[i].line; l < blocks[i].end; l++) above.set(l, item);
    if (!item.id && item.capLine !== undefined) item.id = idAt(shown.slice(blocks[i].line, blocks[i].end).join(' '));
  }
  let noted = 0;
  for (const label of notes.said) if (notes.here.has(label)) noted++;
  return { lines, items, refs, ids, heads, above, noted, loose, odd: placed };
}
// A line that begins as a caption does.
const LOOSE = new RegExp('^[\\s>*_#+-]*(?:<[^<>]*>\\s*)*[*_]{0,3}(?:(圖\\s*|Fig(?:ure|\\.)?\\s*)|(表\\s*|Table\\s*))(' + NUM + ')', 'i');

function innerHeadings(token, lexer, out) {
  for (const t of token.items || token.tokens || []) {
    if (t.type === 'heading') out.push({ shown: () => flat(lexer.inlineTokens(t.text, [])) });
    else if (t.type !== 'code' && (t.items || t.tokens)) innerHeadings(t, lexer, out);
  }
}
const flat = (tokens) => tokens.map((t) => (t.type === 'html' ? '' : t.tokens && t.type !== 'image' ? flat(t.tokens) : t.text === undefined ? t.raw : t.text)).join('');

// Captions on the other side in the whole document (a figure's above it, a table's below): `figures` is
// paired that way, and the kind is left alone, since the page itself reads it differently.
function placeOf(blocks, figures) {
  const odd = { fig: false, tab: false };
  const solid = blocks.map((b, i) => i).filter((i) => blocks[i].type !== 'space');
  for (const kind of ['fig', 'tab']) {
    const at = new Map(figures.filter((x) => x.kind === kind).map((x) => [x.index, x]));
    if (!at.size) continue;
    const step = kind === 'fig' ? 1 : -1; // from a caption to a figure on the wrong side
    const wrong = [];
    let right = 0;
    let alone = 0;
    solid.forEach((i, k) => {
      const t = blocks[i].token;
      if (blocks[i].type !== 'paragraph' || at.has(i) || !(kind === 'fig' ? captions.FIG_CAPTION_RE : captions.TABLE_CAPTION_RE).test(t.text)) return;
      const ok = at.has(solid[k - step]);
      if (ok) right++;
      if (at.has(solid[k + step])) { wrong.push([solid[k + step], i]); if (!ok) alone++; }
    });
    if (!wrong.length || (wrong.length <= right && alone < right)) continue;
    odd[kind] = true;
    for (const x of at.values()) x.caption = null;
    for (const [f, c] of wrong) at.get(f).caption = c;
  }
  return odd;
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
    // The anchors may have a line of their own in front of the words.
    let k = cap.line;
    while (k < cap.end - 1 && bare(lines[k])) k++;
    const line = lines[k];
    item.capBlock = cap.line;
    item.capEnd = cap.end;
    const m = (it.kind === 'fig' ? captions.FIG_CAPTION_RE : captions.TABLE_CAPTION_RE).exec(line);
    if (m) {
      const n = new RegExp('(' + NUM + ')(\\s*[：:])$').exec(m[0]);
      const lead = LEAD.exec(line);
      item.capLine = k;
      item.num = n[1];
      item.col = m[0].length - n[0].length;
      item.word = line.slice(lead[0].length, item.col);
      item.tail = n[2] + /^[*_]{0,3}([ \t\u3000]*)/.exec(line.slice(m[0].length))[1];
      const mark = /[*_]{1,3}(?=[^*_<>]*$)/.exec(m[0].slice(0, m[0].length - n[0].length)); // `**圖 2：** 狀態圖`: its other half is in the rest
      item.title = plainOf(mark ? line.slice(m[0].length).replace(mark[0], '') : line.slice(m[0].length));
      item.anchorAt = /^\s*/.exec(line)[0].length;
      item.id = idAt(lines.slice(cap.line, k).join(' ') + lead[1]);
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
  item.raw = rest.replace(/[ \t]+#+[ \t]*$/, '').trim();
  item.at = at;
  item.cand = null;
  for (const form of HEAD_FORMS) {
    const m = form.exec(rest);
    if (!m) continue;
    // A year, and whatever else counts in thousands, numbers no section.
    if (partsOf(m[2]).every((n) => n < 1000)) {
      item.cand = { pre: m[1], num: m[2], nums: partsOf(m[2]), post: m[3], title: plainOf(item.raw.slice(m[0].length)), sig: (m[1] + '#' + m[3]).replace(/\s+/g, ' ').toLowerCase(),
        marked: /第/.test(m[1]) || /[.．、：:]/.test(m[3]) };
      const title = rest.slice(m[0].length);
      const deep = item.cand.nums.length > 1;
      const plain = !m[1] && !item.cand.marked;
      item.cand.soft = plain && deep && !UNIT.test(title) && UNIT_SOFT.test(title);
      item.cand.unit = plain && (UNIT.test(title) || (deep && (item.cand.soft || NO_SECTION.test(item.cand.num) || (/\.0$/.test(item.cand.num) && /^版本/.test(title)))));
    }
    break;
  }
  item.words = plainOf(item.raw);
  item.title = item.words;
  item.shown = () => {
    if (item.shownText === undefined) item.shownText = flat(lexer.inlineTokens(b.token.text, []));
    return item.shownText;
  };
  return item;
}
// What stands at the head of `h` is its number, or the first words of its title (「10 Gb Ethernet」).
function takeNumber(h, is) {
  const c = is ? h.cand : null;
  h.num = c ? c.num : null;
  h.nums = c ? c.nums : null;
  h.pre = c ? c.pre : '';
  h.post = c ? c.post : '';
  h.col = h.at + h.pre.length;
  h.title = c ? c.title : h.words;
}

// ── the style a document numbers in ──

const most = (list) => {
  const n = new Map();
  let best = null;
  for (const x of list) { n.set(x, (n.get(x) || 0) + 1); if (best === null || n.get(x) > n.get(best)) best = x; }
  return best;
};

const headingsOf = (items) => items.filter((h) => h.kind === 'sec' && !h.empty);
const levelOf = (h, base) => h.depth - base;
// The heading each one stands under: the nearest above it of a higher level.
function parentsOf(heads) {
  const open = [];
  return heads.map((h) => {
    while (open.length && open[open.length - 1].depth >= h.depth) open.pop();
    const up = open[open.length - 1] || null;
    open.push(h);
    return up;
  });
}

// Which headings of `heads` are numbered when level `base` counts 1, 2, 3. Rather none than a guess:
//   the top level begins at 0 or 1 and goes on from there, or, in a file that is a part of a book, at any
//   number that two headings (or its own 5.1) bear out. With no mark behind it (「2 控制」, written as
//   「2 lanes」 and 「10 Gb Ethernet」 are) the whole level has to count up, no two of its titles may be the
//   same words, and none an amount; and 1.0, 1.1 with no numbered heading above them are versions.
function numberedAt(heads, ups, base) {
  const set = new Set();
  const last = (h) => h.cand.nums[h.cand.nums.length - 1];
  const lead = (h) => h.cand.nums.slice(0, -1);
  const forms = new Map();
  for (let d = base; d <= 6; d++) {
    const all = heads.filter((h) => h.depth === d);
    const fit = all.filter((h) => h.cand && h.cand.nums.length === d - base + 1);
    if (!fit.length) continue;
    const sig = most(fit.map((h) => h.cand.sig));
    const own = fit.filter((h) => h.cand.sig === sig);
    const marked = own[0].cand.marked;
    // Its first heading of the level below carries its number: 5 over 5.1.
    const bornOut = (h) => { const kid = heads.find((x, i) => ups[i] === h && x.depth === d + 1 && x.cand && x.cand.nums.length === d - base + 2); return !!kid && last(kid) <= 1 && same(lead(kid), h.cand.nums); };
    const next = (a, b) => !!a && !!b && same(lead(a), lead(b)) && last(b) === last(a) + 1;
    const got = [];
    if (d === base) {
      const [a, b] = own;
      if (!marked && !countsUp(own, ups, heads)) continue;
      const starts = last(a) <= 1 ? marked || own.some((h) => last(h) === last(a) + 1) || bornOut(a) : (marked && next(a, b)) || bornOut(a);
      if (!starts) continue;
      let prev = null;
      own.forEach((h, i) => {
        if (marked || !prev || next(prev, h) || last(prev) === last(h) || next(h, own[i + 1]) || bornOut(h)) { got.push(h); prev = h; }
      });
    } else {
      if (!marked && !set.size) continue;
      const runs = new Map();
      const at = new Map(heads.map((h, i) => [h, i]));
      for (const h of own) { const up = ups[at.get(h)]; if (!runs.has(up)) runs.set(up, []); runs.get(up).push(h); }
      for (const [up, run] of runs) {
        const chapter = up && up.depth === d - 1 && set.has(up) ? up.cand.nums : null;
        const from = got.length;
        let prev = null;
        run.forEach((h, i) => {
          const inPlace = same(lead(h), chapter);
          const beside = next(h, run[i + 1]) && (inPlace || prev || last(h) <= 1);
          const goesOn = prev && (next(prev, h) || same(prev.cand.nums, h.cand.nums));
          // 2.4 after 2.2 in chapter 2: one is missing.
          if (h.cand.unit && !(inPlace && (prev ? next(prev, h) : last(h) <= 1 && next(h, run[i + 1])))) return;
          const fitsIn = inPlace && (prev ? last(h) > last(prev) : last(h) <= 1);
          if (marked || goesOn || beside || fitsIn || (inPlace && bornOut(h))) { got.push(h); prev = h; }
        });
        // A few among plain titles, and none of them its chapter's own: whatever the other chapters do.
        const mine = got.slice(from);
        const all = heads.filter((x, i) => ups[i] === up && x.depth === d).length;
        if (mine.length * 2 < all && !mine.some((h) => same(lead(h), chapter))) got.length = from;
      }
    }
    // One written another way at the head or in the middle of the row (`1. 2、 3.`) is in it all the same.
    const row = new Set(got);
    let prev = null;
    all.forEach((h, i) => {
      if (row.has(h)) { prev = h; return; }
      if (!fit.includes(h) || h.cand.sig === sig || !(next(prev, h) || last(h) <= 1)) return;
      // At its end only below the top level: 4.3 after 4.2. is a number, 「3 Gb」 after 2. may be none.
      if (!(d > base && next(prev, h)) && !next(h, all.slice(i + 1).find((x) => row.has(x)))) return;
      got.push(h);
      prev = h;
    });
    if (!got.length) continue;
    if (d === base && got.length * 2 < all.length && !(marked && got.some((h, i) => next(got[i - 1], h)))) continue; // a few among plain titles
    got.forEach((h) => set.add(h));
    forms.set(d, { pre: own[0].cand.pre, post: own[0].cand.post, like: own[0].cand.num, sig, marked, pad: padOf(got.map((h) => h.cand.num)) });
  }
  return { set, forms, base };
}

// Is every one of `own` one more than the one before it, their titles all different, and no amount?
function countsUp(own, ups, heads) {
  const said = new Map();
  let prev = null;
  for (const h of own) {
    const up = ups[heads.indexOf(h)];
    const n = h.cand.nums[0];
    const more = repeats(h.cand.title);
    if (h.cand.unit) return false;
    if (prev && n !== prev.n + 1 && !(more && n === prev.n) && !(up !== prev.up && n <= 1)) return false;
    prev = { n, up };
    if (more) continue;
    if (!said.has(up)) said.set(up, new Set());
    const words = h.cand.title.toLowerCase().replace(/s(?![a-z0-9])/g, '');
    if (said.get(up).has(words)) return false;
    said.get(up).add(words);
  }
  return true;
}
// 「2. 控制（續）」, "2. Control (continued)": the same section once more.
const repeats = (title) => /[(（]\s*(?:續|cont(?:['’]?d|inued|\.)?\.?)\s*[)）]/i.test(title);

// Reads which headings of `model` are numbered, and how.
function numberHeadings(model) {
  const heads = headingsOf(model.items);
  const ups = parentsOf(heads);
  let best = null;
  for (const base of new Set(heads.filter((h) => h.cand && h.depth - h.cand.nums.length + 1 >= 1).map((h) => h.depth - h.cand.nums.length + 1))) {
    const at = numberedAt(heads, ups, base);
    if (at.set.size && (!best || at.set.size > best.set.size)) best = at;
  }
  for (const h of heads) takeNumber(h, !!best && best.set.has(h));
  model.sec = best && headingStyle(heads, ups, best);
  // The only 3.2 of a file, and not in its place, says nothing about the others.
  const deep = heads.filter((h) => h.nums && h.nums.length > 1);
  if (deep.length !== 1 || !offOf(deep, model.sec, heads)) return;
  best.set.delete(deep[0]);
  best.forms.delete(deep[0].depth);
  takeNumber(deep[0], false);
  model.sec = best.set.size ? headingStyle(heads, ups, best) : null;
}
// { base, levels, forms, first: the number before the first of the top level, whole: no top level here,
//   restart: it counts anew under each heading above it, starts: heading → 0 or 1, what the row below it begins with }
function headingStyle(heads, ups, { forms, base }) {
  const tops = heads.filter((h) => h.nums && h.depth === base);
  const style = { base, levels: new Set(forms.keys()), forms, whole: !tops.length, restart: false, starts: new Map(), usual: new Map() };
  heads.forEach((h, i) => {
    if (!h.nums) return;
    if (!style.starts.has(ups[i])) style.starts.set(ups[i], new Map());
    const at = style.starts.get(ups[i]);
    if (!at.has(h.depth)) at.set(h.depth, h.nums[h.nums.length - 1] ? 1 : 0);
  });
  for (const d of style.levels) style.usual.set(d, most([...style.starts.values()].filter((at) => at.has(d)).map((at) => at.get(d))));
  style.first = tops.length ? [tops[0].nums[0] - 1] : heads.find((h) => h.nums).nums.slice(0, -1);
  if (base > 1 && tops.length) {
    const again = Object.assign({}, style, { restart: true });
    if (offOf(heads, again) < offOf(heads, style)) style.restart = true;
  }
  return style;
}
const fits = (h, style) => !!h.nums && !h.empty && style.levels.has(h.depth) && h.nums.length === h.depth - style.base + 1;
const offOf = (heads, style, all) => { const want = planHeadings(all || heads, style); return heads.filter((h) => want.get(h) && !same(want.get(h), h.nums)).length; };

// The numbers the headings of `items` should have, by item; null: one with no number above it to go by.
// `extra` are headings that get one though they have none; `old` says which heading of the document the
// style is of a heading is.
function planHeadings(items, style, extra, old) {
  const out = new Map();
  if (!style) return out;
  const heads = headingsOf(items);
  const ups = parentsOf(heads);
  const was = old || ((h) => h);
  const free = style.whole ? Math.min(...style.levels) : 0; // the level that has only its own word for its chapter
  const counts = new Map(); // depth → how far its row has come
  const over = new Map();   // depth → the number the row below hangs on
  const row = (h, i) => { const at = style.starts.get(ups[i] ? was(ups[i]) : null); return at && at.has(h.depth) ? at.get(h.depth) : style.usual.get(h.depth) === 0 ? 0 : 1; };
  const given = new Map();  // a heading's number as it stands → the one it gets
  heads.forEach((h, i) => {
    for (const d of [...counts.keys()]) if (d > h.depth && (d !== style.base || style.restart)) counts.delete(d);
    for (const d of [...over.keys()]) if (d > h.depth) over.delete(d);
    over.delete(h.depth);
    if (extra && extra.has(h) ? !extra.get(h) : !fits(h, style)) return;
    if (h.nums && repeats(h.title) && counts.has(h.depth) && given.has(h.nums.join('.'))) {
      out.set(h, given.get(h.nums.join('.')));
      over.set(h.depth, out.get(h));
      return;
    }
    let chapter = h.depth === style.base ? [] : over.get(h.depth - 1);
    if (h.depth === free && free !== style.base) {
      const first = fits(h, style) ? h : heads.find((x, k) => k > i && ups[k] === ups[i] && x.depth === h.depth && fits(x, style));
      if (!counts.has(h.depth)) over.set(-1, first ? first.nums.slice(0, -1) : null);
      chapter = over.get(-1);
      if (chapter && fits(h, style) && !same(h.nums.slice(0, -1), chapter)) { out.set(h, null); return; } // from under another word
    }
    if (!chapter) { out.set(h, null); return; }
    const from = h.depth === style.base && !style.restart ? style.first[0] + 1 : row(h, i);
    const n = counts.has(h.depth) ? counts.get(h.depth) + 1 : from;
    counts.set(h.depth, n);
    over.set(h.depth, chapter.concat(n));
    out.set(h, chapter.concat(n));
    if (h.nums) given.set(h.nums.join('.'), out.get(h));
  });
  return out;
}

// Captions of one kind: 「圖 1」 counts through, 「圖 3-1」 starts again at every
// chapter. `counts` says whether a figure with no caption takes a number too;
// `chapter` where the 3 comes from: the number of the heading above ('number'),
// its place when the headings have none ('place'), or the captions themselves ('written').
const STYLES = [];
for (const chapter of ['number', 'place', 'written']) for (const counts of ['all', 'captioned']) STYLES.push({ chapter, counts });
function captionStyle(model, kind, headNums, hs) {
  const items = model.items;
  const own = items.filter((x) => x.kind === kind && x.nums);
  if (!own.length || model.odd[kind]) return null;
  const depth = most(own.map((x) => x.nums.length));
  const like = (own.find((x) => x.nums.length === depth) || own[0]);
  let best = null;
  for (const s of STYLES) {
    if (depth === 1 && s.chapter !== 'number') continue;
    if (s.chapter === 'number' && depth > 1 && !hs) continue;
    const style = Object.assign({ depth, like: like.num, word: like.word, tail: like.tail, pad: padOf(own.map((x) => x.num)), zero: !own[0].nums[own[0].nums.length - 1] }, s);
    // One this way says nothing about is as bad as one it contradicts.
    const offIn = (want) => own.filter((x) => !same(want.get(x), x.nums)).length;
    const want = planCaptionNumbers(items, kind, style, headNums, hs);
    const off = offIn(want);
    if (!best || off < best.off) best = { style, off };
    // A part of a longer text begins at any number and goes on from there.
    const from = want.get(own[0]);
    const later = off && from && own[0].nums.length === from.length ? own[0].nums[from.length - 1] - from[from.length - 1] : 0;
    if (later <= 0) continue;
    const part = Object.assign({}, style, { start: later });
    const partOff = offIn(planCaptionNumbers(items, kind, part, headNums, hs));
    if (partOff < best.off) best = { style: part, off: partOff };
  }
  return best.off && elsewhere(own, model.loose[kind]) ? null : best.style;
}
// The numbers missing between the captions `own` are all on captions that stand at no figure md2doc knows
// (a drawing in plain text, 「圖 2」 without a colon): the document counts more than can be seen here.
function elsewhere(own, loose) {
  const seen = new Set(loose.map((n) => n.join('.')));
  const last = new Map();
  let gaps = 0;
  for (const x of own) {
    const chapter = x.nums.slice(0, -1).join('.');
    const n = x.nums[x.nums.length - 1];
    const from = last.has(chapter) ? last.get(chapter) : Math.min(n, 1) - 1;
    if (n < from) return false;
    if (n === from && last.has(chapter) && !again(x)) return false;
    for (let k = from + 1; k < n; k++) { if (!seen.has((chapter ? chapter + '.' : '') + k)) return false; gaps++; }
    last.set(chapter, n);
  }
  return gaps > 0;
}
// 「表 2（續）」, "Table 2 … (Cont'd)": the same number once more.
const again = (x) => /[(（]\s*(?:續[^)）]*|cont(?:['’]?d|inued|\.)?\.?)\s*[)）]|(?:續|\bcontinued|\bcont['’]d)[*_\s]*$/i.test(x.title);
// The number of every figure (table) of `kind`, by item, captioned or not.
function planCaptionNumbers(items, kind, style, headNums, hs) {
  const out = new Map();
  const levels = style.depth - 1;
  // Before the first heading there is a chapter only in a file that is one itself.
  let chapter = levels && style.chapter === 'number' && hs && hs.whole && hs.first.length >= levels ? hs.first.slice(0, levels) : null;
  let at = '';
  const from = style.zero ? -1 : 0;
  let n = from;
  const heads = headingsOf(items);
  const given = new Map(); // a caption's number as it stands → the one it gets
  const top = heads.filter((h) => h.depth === 1).length > 1 ? 1 : 2;
  const place = [];
  for (const x of items) {
    if (x.kind === 'sec') {
      if (!levels || x.empty) continue;
      if (style.chapter === 'number') {
        const nums = headNums.get(x) || (x.cand && x.cand.pre ? x.cand.nums : null);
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
    if (key !== at || !out.size) { n = from + (out.size ? 0 : style.start || 0); at = key; }
    if (x.nums && again(x) && given.has(x.nums.join('.'))) { out.set(x, given.get(x.nums.join('.'))); continue; }
    out.set(x, (levels ? chapter : []).concat(n + 1));
    if (x.nums) given.set(x.nums.join('.'), out.get(x));
    if (style.counts === 'all' || x.nums) n++;
  }
  return out;
}

// Everything about how `model` numbers, and the number each item should have.
function styleOf(model) {
  if (model.style) return model.style;
  const sec = model.sec;
  const written = new Map(model.items.filter((h) => h.kind === 'sec' && sec && fits(h, sec)).map((h) => [h, h.nums]));
  model.style = { sec, fig: captionStyle(model, 'fig', written, sec), tab: captionStyle(model, 'tab', written, sec) };
  return model.style;
}
const KINDS = ['fig', 'tab'];

// → Map item → its number (array) by `style`; `written` keeps the headings' own
// numbers for the chapters of the captions.
function wanted(items, style, extra, keepHeads, old) {
  const want = planHeadings(items, style.sec, extra, old);
  const heads = new Map();
  for (const h of items) {
    if (h.kind !== 'sec' || !want.has(h)) continue;
    const n = (keepHeads && h.nums) || want.get(h) || h.nums;
    if (n) heads.set(h, n);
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
  for (const h of model.heads) {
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
  for (const [h, slug] of s.gh) if (!bySlug.has(slug)) bySlug.set(slug, { item: h.kind ? h : null, set: 'gh' });
  for (const [h, slug] of s.md) bySlug.set(slug, { item: h.kind ? h : null, set: 'md' });
  for (const [id, places] of model.ids) {
    const p = places[0];
    // An anchor names the item in front of whose words it stands, or the one right below its own line.
    const item = model.above.get(p.line) || model.items.find((x) => x.capLine === p.line || (x.id === id && x.capLine !== undefined)) || null;
    byId.set(id, item);
  }
  model.targets = { byId, bySlug, slugs: s };
  return model.targets;
}
const PAGE_IDS = /^(?:|top)$/i;
const NOTE_ID = /^fn(?:ref)?-(\d+)(?:-\d+)?$/; // what the page gives a footnote
function resolve(model, id) {
  const t = targetsOf(model);
  if (t.byId.has(id)) return { item: t.byId.get(id), slug: null };
  const hit = t.bySlug.get(id);
  const note = !hit && NOTE_ID.exec(id);
  if (note && +note[1] > 0 && +note[1] <= model.noted) return { item: null, slug: null };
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
const styleOfNew = (style, like) => spell(like, style.like, style.pad);

// The links in `model` brought to the numbers of `final` (item → text of its number). `before` says what
// number an item had, as a text; a link that named another one is left as `strict` asks, and counted.
function followRefs(model, final, edits, before, strict) {
  let left = 0;
  let done = 0;
  for (const r of model.refs) {
    const to = resolve(model, r.id);
    if (!to || !to.item || quiet(model, to.item)) continue;
    const num = final.get(to.item) || to.item.num;
    const was = before(to.item);
    const has = num && was && numberIn(r.label, to.item, was);
    if (!has || same(partsOf(has.num), partsOf(num)) && has.num.length === num.length) continue;
    const right = same(partsOf(has.num), partsOf(was));
    if (same(partsOf(has.num), partsOf(num)) && !(right && has.num === was)) continue; // 「圖 1」 for 圖 01 is the author's way
    if (strict && !right) { left++; continue; }
    const p = r.place(has.at);
    edits.add(p.line, p.col, has.num.length, has.num === was ? num : spell(partsOf(num), sepsOf(has.num).length === partsOf(num).length - 1 ? has.num : num));
    done++;
  }
  return { left, done };
}
// A kind of caption this document places or counts in a way of its own.
const quiet = (model, item) => item.kind !== 'sec' && !styleOf(model)[item.kind];
// A link by a heading's own name (`#2-控制`) goes on leading there when the number in the name moves.
function followSlugs(model, edited, edits) {
  const named = model.refs.filter((r) => { const to = resolve(model, r.id); return to && to.slug && to.item; });
  if (!named.length) return;
  const said = new Set();
  const after = slugs(model, (h) => (edited.has(h) ? edited.get(h) : h.shown()));
  for (const r of named) {
    const to = resolve(model, r.id);
    const slug = after[to.slug].get(to.item);
    const p = r.idPlace();
    if (slug === r.id || said.has(p.line + ':' + p.col)) continue;
    said.add(p.line + ':' + p.col); // the one line that several `[text][name]` share
    edits.add(p.line, p.col, r.written.length, slug);
  }
}

// ── numbers that hang on a chapter's and are not counted ──
// 2.3 alone under chapter 2, 14.6.1 on the level of 14.6, `7.4b`: when their chapter moves they are told of, and
// 更新編號 puts the chapter's new number in front.
const TRAIL = /^(\d+(?:\.\d+)+)[a-h]?(?![A-Za-z0-9./-])/; // not 2.5/5G or 2.5-inch
const trailOf = (h) => { const m = !(h.cand && h.cand.unit) && TRAIL.exec(h.raw); return m ? partsOf(m[1]) : null; };
const hangsOn = (h, nums) => { const t = trailOf(h); return !!t && t.length > nums.length && same(t.slice(0, nums.length), nums); };
const trailKey = (h, chapter) => '^' + chapter.depth + ' ' + leftKey(h);
// The headings of `model` that `keys` names so: [heading, its chapter].
function trailsOf(model, keys) {
  if (![...keys].some((k) => k[0] === '^')) return [];
  const heads = headingsOf(model.items);
  const ups = parentsOf(heads);
  const out = [];
  heads.forEach((h, i) => {
    for (let c = ups[i]; c; c = ups[heads.indexOf(c)]) if (c.nums && !h.nums && trailOf(h) && keys.has(trailKey(h, c))) { out.push([h, c]); return; }
  });
  return out;
}
// The first parts of the number at the head of `h`, as many as `num` has, become `num`.
function putChapter(h, num, edits, w) {
  const had = TRAIL.exec(h.raw)[1];
  const front = had.split('.').slice(0, partsOf(num).length).join('.');
  const now = partsOf(num).join('.') + had.slice(front.length);
  edits.add(h.line, h.at, front.length, partsOf(num).join('.'));
  if (h.cand) takeNumber(h, true);
  w.final.set(h, now);
  w.headTexts.set(h, h.shown().replace(had, now));
  return had;
}

// `extra`: heading → the form its level is numbered in: one that gets a number, or takes the one it has to another level.
function writeNumbers(model, want, may, edits, extra) {
  const final = new Map();
  const headTexts = new Map();
  const moved = [];
  const style = styleOf(model);
  for (const x of model.items) {
    const n = want.get(x);
    if (extra && extra.has(x)) {
      const form = extra.get(x);
      if (!form) {
        edits.add(x.line, x.at, x.pre.length + x.num.length + x.post.length, '');
        const t = x.shown();
        headTexts.set(x, t.slice(t.indexOf(x.num) + x.num.length + x.post.length));
        moved.push(x);
        continue;
      }
      if (!n) continue;
      const num = spell(n, form.like, form.pad);
      edits.add(x.line, x.at, x.num === null ? 0 : x.pre.length + x.num.length + x.post.length, form.pre + num + form.post);
      final.set(x, num);
      const t = x.shown();
      headTexts.set(x, form.pre + num + form.post + (x.num === null ? t : t.slice(t.indexOf(x.num) + x.num.length + x.post.length)));
      if (x.num !== null) moved.push(x);
      continue;
    }
    if (!isOff(want, x) || !may(x)) continue;
    const form = x.kind === 'sec' ? style.sec.forms.get(x.depth) : style[x.kind];
    const num = spell(n, x.nums.length === n.length ? x.num : form ? form.like : '', form && form.pad);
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
function look(lines, left) {
  const model = read(lines);
  if (!model.look) model.look = { stale: updateAll(lines).changed, dead: deadRefs(model) };
  return left && left.length && (leftOf(model, left).length || trailsOf(model, new Set(left)).length) ? { stale: updateAll(lines, left).changed, dead: model.look.dead } : model.look;
}
// The headings of `model` that `left` names (settle()) and that still have a number of another level.
function leftOf(model, left) {
  const keys = new Set(left);
  return keys.size ? headingsOf(model.items).filter((h) => h.cand && !h.nums && keys.has(leftKey(h))) : [];
}

// The same, told one by one for `--check`: the first number of each kind that is off (`more` after it),
// and the references that name another number than their target carries.
function faults(lines) {
  const model = read(lines);
  const want = wanted(model.items, styleOf(model), null, false);
  const out = [];
  for (const kind of ['fig', 'tab', 'sec']) {
    const off = model.items.filter((x) => x.kind === kind && isOff(want, x));
    if (off.length) out.push({ kind, line: off[0].capLine, num: off[0].num, want: spell(want.get(off[0]), off[0].num, kind === 'sec' ? styleOf(model).sec.forms.get(off[0].depth).pad : styleOf(model)[kind].pad), more: off.length - 1 });
  }
  for (const r of model.refs) {
    const to = resolve(model, r.id);
    const has = to && to.item && to.item.num && !quiet(model, to.item) && numberIn(r.label, to.item, to.item.num);
    if (has && !same(partsOf(has.num), partsOf(to.item.num))) out.push({ ref: r.text.replace(/\s+/g, ' '), id: r.id, line: r.line, num: has.num, want: to.item.num });
  }
  return out;
}

// 更新編號: every number in the document as its style wants it.
// `left`: headings that kept the number of another level (settle()); one gets its level's, or loses it where
// the level has none.
function updateAll(lines, left) {
  let model = read(lines);
  let old = left && leftOf(model, left);
  const extra = new Map();
  const keys = new Set(left);
  const trail = trailsOf(model, keys).length > 0;
  if (trail || (old && old.length)) {
    const at = new Set(old.map((h) => h.line));
    model = copyOf(model);
    old = headingsOf(model.items).filter((h) => at.has(h.line));
  }
  const style = styleOf(model);
  for (const h of old || []) { takeNumber(h, true); extra.set(h, (style.sec && style.sec.forms.get(h.depth)) || null); }
  const want = wanted(model.items, style, extra, false);
  const edits = createEdits(lines);
  const w = writeNumbers(model, want, () => true, edits, extra);
  const had = new Map();
  if (trail) for (const [h, c] of trailsOf(model, keys)) {
    const num = w.final.get(c) || c.num;
    if (!hangsOn(h, partsOf(num))) had.set(h, putChapter(h, num, edits, w));
  }
  const r = followRefs(model, w.final, edits, (x) => had.get(x) || x.num, false);
  followSlugs(model, w.headTexts, edits);
  const list = edits.list();
  return { edits: list, changed: w.moved.length + had.size + r.done };
}

// A write is over: `before` the lines it began with, `after` what it wrote.
//   o.op       { startLine, endLine, before, after } of the write (1-based), which says what of `after` is new
//   o.pending  Map id → 0-based line in `after` of the target that id is promised to (the @ menu)
//   o.gone     the headings with a number that earlier steps took out, as written: put back in, one has its number still
//   o.left     what earlier steps answered as `left`
// → { edits, changed, lost, stale, dead, kept, gone, left }: the line edits that belong to the same step, how many numbers
// moved, whether a link lost its target in it, what is left as look() counts it, and how many sections
// lost the chapter their number hangs on; `gone` the numbered headings this step took out, `left` those that
// went to another level and kept the number of the old one, or whose chapter has another number now (look() and updateAll() are told of them).
function settle(before, after, o) {
  const opts = o || {};
  const was = read(before);
  let model = copyOf(read(after));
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
      } else first.add(p.line, p.col, p.raw.length, p.raw.replace(/(["'])[^"']*/, (m, q) => q + freeId(id, model.ids)));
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
  if (prepared.length) model = copyOf(read(base));

  const edits = createEdits(base);
  let changed = 0;
  let kept = 0;
  let gone = [];
  const trails = [];
  const left = new Set(); // moved to another level, and its number is still that of the old one
  if (was.items.length || model.items.length) {
    const wasStyle = styleOf(was);
    const own = styleOf(model);
    const pairs = wasStyle.sec ? sameHeadings(was, model, wasStyle.sec, opts.gone) : new Map();
    const style = { sec: wasStyle.sec || own.sec, fig: wasStyle.fig || own.fig, tab: wasStyle.tab || own.tab };
    for (const kind of KINDS) if (was.odd[kind] || (model.odd[kind] && !wasStyle[kind])) style[kind] = null;
    model.style = style;
    const there = new Set([...pairs.values()].filter((x) => !x.copy).map((x) => x.item));
    gone = headingsOf(was.items).filter((h) => h.nums && !there.has(h)).map((h) => h.raw);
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
    for (const x of model.items) {
      if (x.kind === 'sec' && wasStyle.sec) { if (!pairs.has(x) || pairs.get(x).copy) fresh.add(x); continue; }
      const k = keyOf(x);
      if (known.get(k)) known.set(k, known.get(k) - 1); else fresh.add(x);
    }

    const extra = new Map();
    const heads = headingsOf(model.items);
    const relevel = (h) => pairs.has(h) && pairs.get(h).item.depth !== h.depth;
    if (!frozen.sec) {
      const ups = parentsOf(heads);
      const counted = (x) => extra.has(x) || (!relevel(x) && fits(x, style.sec));
      // As the one before it in its chapter has it (behind 「參考資料」 none), else as the next one, else as
      // the nearest of its level before it.
      const asBeside = (h, i) => {
        const row = heads.filter((x, k) => x.depth === h.depth && ups[k] === ups[i]);
        const at = row.indexOf(h);
        if (at > 0) return counted(row[at - 1]);
        const next = row.slice(1).find((x) => !fresh.has(x) && !relevel(x));
        if (next) return counted(next);
        const level = heads.filter((x) => x.depth === h.depth && (x === h || !relevel(x) || extra.has(x)));
        const k = level.indexOf(h);
        return level.length > 1 ? counted(level[k - 1] || level[1]) : null;
      };
      heads.forEach((h, i) => {
        const moves = relevel(h) && !!h.nums;
        const other = fresh.has(h) && !!h.nums && h.nums.length !== h.depth - style.sec.base + 1; // 7.1.2 put in among 3.1, 3.2
        if (!moves && !other && (h.nums || (!fresh.has(h) && !relevel(h)))) return;
        const beside = asBeside(h, i);
        if (moves && beside === null && h.depth > style.sec.base && !style.sec.levels.has(h.depth) && style.sec.levels.has(h.depth - 1)) {
          // The first of its level: written as its chapter is, without the mark.
          const up = style.sec.forms.get(h.depth - 1);
          if (!up.pre) style.sec = Object.assign({}, style.sec, { levels: new Set([...style.sec.levels, h.depth]), forms: new Map([...style.sec.forms, [h.depth, { pre: '', post: ' ', like: '', pad: up.pad }]]) });
        }
        const form = style.sec.forms.get(h.depth);
        if (form && style.sec.levels.has(h.depth) && (beside === null ? moves : beside)) extra.set(h, form);
        else if (moves || other) { takeNumber(h, false); if (moves) left.add(h); }
      });
    } else if (wasStyle.sec) for (const h of heads) if (relevel(h) && h.nums && !fits(h, wasStyle.sec)) left.add(h);
    const want = wanted(model.items, style, extra, frozen.sec, (h) => (pairs.has(h) ? pairs.get(h).item : h));
    const w = writeNumbers(model, want, (x) => !frozen[x.kind], edits, extra);
    const had = new Map();
    if (!frozen.sec) {
      const ups = parentsOf(heads);
      const upOf = (h) => ups[heads.indexOf(h)];
      for (const h of heads) {
        if (h.nums || fresh.has(h) || w.final.has(h) || !trailOf(h)) continue;
        let c = upOf(h);
        while (c && !(pairs.has(c) && w.final.has(c) && pairs.get(c).item.nums && hangsOn(h, pairs.get(c).item.nums))) c = upOf(c);
        if (!c) continue;
        // The only section of its chapter, and written as one: it goes along.
        const only = upOf(h) === c && ups.filter((x) => x === c).length === 1;
        if (only && h.cand && h.cand.nums.length === c.nums.length + 1 && h.cand.nums.length === h.depth - style.sec.base + 1) had.set(h, putChapter(h, w.final.get(c), edits, w));
        else trails.push(trailKey(h, c));
      }
    }
    const hadNum = (x) => {
      if (had.has(x)) return had.get(x);
      const old = x.kind === 'sec' && wasStyle.sec && !(x.id && was.ids.has(x.id)) ? (pairs.has(x) && !pairs.get(x).copy ? pairs.get(x).item : null) : resolveSame(was, x, fresh);
      return old ? old.num : x.num;
    };
    const r = followRefs(model, w.final, edits, hadNum, true);
    // Its chapter is gone: whose number it goes on under is the author's to say.
    if (!frozen.sec && !typedInPlace(was.items, model.items)) kept = model.items.filter((h) => h.kind === 'sec' && h.nums && want.get(h) === null && pairs.has(h) && wasWant.get(pairs.get(h).item)).length;
    followSlugs(model, w.headTexts, edits);
    changed = w.moved.filter((x) => !fresh.has(x)).length + had.size + r.done;
  }
  const second = edits.list();
  const lines = applyEdits(base, second);
  const out = merge(after, prepared, second);
  // As they read now: a number inside the title can have moved with them.
  const keys = [...(opts.left || [])].concat(trails, headingsOf(read(lines).items).filter((h) => [...left].some((x) => x.line === h.line)).map(leftKey));
  const now = look(lines, keys);
  const wasDead = new Set(deadRefs(was).map((r) => r.id));
  // Something was put in, taken out or moved: whose numbers are wrong is worth saying again.
  const moved = was.items.length !== model.items.length || !typedInPlace(was.items, model.items);
  return { edits: out, lines, changed, moved, lost: now.dead.some((r) => !wasDead.has(r.id)), stale: now.stale, dead: now.dead.length, kept, gone, left: keys };
}
const leftKey = (h) => h.depth + ' ' + h.raw;
// `read` keeps what it read; a step reads the same lines in the light of those before it.
function copyOf(model) {
  const twin = new Map(model.items.map((x) => [x, Object.assign({}, x)]));
  const all = (map) => new Map([...map].map(([k, x]) => [k, twin.get(x)]));
  // What each row begins with is kept by heading, so it goes over to the twins.
  const starts = model.sec && model.sec.starts;
  const sec = starts ? Object.assign({}, model.sec, { starts: new Map([...starts].map(([h, at]) => [twin.get(h) || h, at])) }) : model.sec;
  return Object.assign({}, model, { sec, items: [...twin.values()], heads: model.heads.map((h) => twin.get(h) || h), above: all(model.above), style: null, targets: null, look: null });
}
// Heading of `model` → { item: the one of `was` it is, copy: true when that one is there already }, and with it
// whether what it begins with is a number: as it was read before. In a new one, only what is written just
// like its level's, or 7.1 in a level that has 3.1 and where it `belongs`. With no mark behind it a single number is the title's
// (`## 10 Gb Ethernet`), but for one with its own 7.1 below it, one that was just taken out (`gone`), and
// the very number that belongs there.
function sameHeadings(was, model, style, gone) {
  const heads = headingsOf(model.items);
  const olds = headingsOf(was.items);
  const pairs = new Map();
  const left = new Set(olds);
  const by = (key) => { const map = new Map(); for (const x of olds) { const k = key(x); if (!map.has(k)) map.set(k, []); map.get(k).push(x); } return map; };
  const pass = (key, may) => {
    const map = by(key);
    for (const h of heads) {
      if (pairs.has(h)) continue;
      const item = (map.get(key(h)) || []).find((x) => left.has(x));
      if (item && (!may || may(h, item))) { pairs.set(h, { item, copy: false }); left.delete(item); }
    }
  };
  const words = (h) => (h.cand ? h.cand.title : h.words);
  pass((h) => h.depth + ' ' + h.raw);
  pass((h) => h.raw);
  pass((h) => h.depth + ' ' + words(h));
  const raws = by((h) => h.raw);
  for (const h of heads) if (!pairs.has(h) && raws.has(h.raw)) pairs.set(h, { item: raws.get(h.raw)[0], copy: true });
  const known = heads.filter((h) => pairs.has(h));
  for (const h of known) {
    const item = pairs.get(h).item;
    // Words typed into a title that had no number, or a number retyped, are read as they stand.
    takeNumber(h, !!h.cand && (h.raw === item.raw ? !!item.nums : !!item.nums && h.cand.sig === item.cand.sig));
  }
  const rest = heads.filter((h) => !pairs.has(h));
  for (const h of rest) takeNumber(h, false);
  const old = (h) => (pairs.has(h) ? pairs.get(h).item : h);
  const cut = new Set(gone);
  const ups = parentsOf(heads);
  // 7.1 as a number: under chapter 7, with its 7 or its 7.2 in the same paste, or just taken out of this document.
  const belongs = (h) => {
    const up = ups[heads.indexOf(h)];
    const hangs = (nums) => nums.length < h.cand.nums.length && same(nums, h.cand.nums.slice(0, nums.length));
    return cut.has(h.raw) || (!!up && !!up.nums && hangs(up.nums)) ||
      rest.some((x) => x !== h && x.cand && !x.cand.unit && (hangs(x.cand.nums) || (x.cand.nums.length === h.cand.nums.length && same(x.cand.nums.slice(0, -1), h.cand.nums.slice(0, -1)))));
  };
  for (const h of rest) {
    const form = style.forms.get(h.depth);
    if (!form || !h.cand) continue;
    const deep = h.depth - style.base + 1;
    if (h.cand.nums.length > 1) {
      if (deep < 2 || (h.cand.unit && !h.cand.soft)) continue;
      takeNumber(h, true);
      if (!same(planHeadings(model.items, style, null, old).get(h), h.nums) && (h.cand.soft || !belongs(h))) takeNumber(h, false);
      continue;
    }
    if (deep > 1) continue;
    if (h.cand.sig === form.sig && form.marked) { takeNumber(h, true); continue; }
    if (cut.has(h.raw)) { takeNumber(h, true); continue; }
    if (h.cand.marked || h.cand.unit) continue;
    const kid = heads[heads.indexOf(h) + 1];
    if (kid && kid.depth === h.depth + 1 && rest.includes(kid) && kid.cand && kid.cand.nums.length === 2 && kid.cand.nums[0] === h.cand.nums[0]) { takeNumber(h, true); continue; }
    takeNumber(h, h.cand.sig === form.sig);
    if (h.nums && !same(planHeadings(model.items, style, null, old).get(h), h.nums)) takeNumber(h, false);
  }
  return pairs;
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
// What goes together when a figure or a table is moved, copied or deleted: it, its caption, and a line of
// anchors alone in front of them. { line: the figure's, from, to }, lines 0-based, `to` past the end.
const ANCHORS_RE = /^\s*(?:<a\s[^<>]*>\s*<\/a>\s*)+$/;
function units(lines) {
  const model = read(lines);
  const out = [];
  for (const x of model.items) {
    if (x.kind === 'sec') continue;
    let from = x.line;
    let to = x.end;
    if (x.capBlock !== undefined) { from = Math.min(from, x.capBlock); to = Math.max(to, x.capEnd); }
    // Up over the anchors and the blank lines. Other html in front (a <div> around the figure) is not the
    // figure's, nor is an anchor written in the same block as such a line.
    for (let l = from - 1; l >= 0 && (!lines[l].trim() || (model.above.get(l) === x && ANCHORS_RE.test(lines[l]))); l--) {
      if (lines[l].trim() && !(model.above.get(l - 1) === x && !ANCHORS_RE.test(lines[l - 1]))) from = l;
    }
    if (from < x.line || to > x.end) out.push({ line: x.line, from, to });
  }
  return out;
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

return { countHeadings, read: (lines) => read(lines), look, faults, updateAll, settle, applyEdits, targets, targetOf, prefixes, units, newId, idFor, slugBase, numberIn, deadRefs: (lines) => deadRefs(read(lines)), MATH };
});
