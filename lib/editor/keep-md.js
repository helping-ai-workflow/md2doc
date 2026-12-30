'use strict';
/* Injected into the edit page as `window.md2docKeepMd`, ahead of table-md.js
   (server.js), so it must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docKeepMd = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The author's spelling, kept through an edit. The editor writes an edited
// text from the page, in one spelling of its own: a bare address comes out as
// `[address](address)`, `_em_` as `*em*`, `[t][r]` as `[t](target)`. Only the
// words that were edited may change, so every place where the new text differs
// from the source is put back as the source has it, when the whole text then
// still READS the same (parsed by marked, compared as HTML). An edit never
// reads the same, so it always stays.

// What marked alone does not know and the page does: `$…$`, a `$$` block,
// `[[…]]`, `~sub~` and `^sup^`. The rules are lib/md2doc.js's and its KaTeX extension's
// (test/keep-md.test.js keeps them equal). Each is read as its own source:
// `\{` in a formula is not `{`.
const CJK_MATH_NEIGHBOUR = /[\u2E80-\u2FFF\u3000-\u303F\u3040-\u30FF\u3100-\u312F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;
const INLINE_MATH_RULE = new RegExp('^(\\${1,2})(?!\\$)((?:\\\\.|[^\\\\\\n])*?(?:\\\\.|[^\\\\\\n\\$]))\\1(?=[\\s?!\\.,:？！。，：]|' +
  CJK_MATH_NEIGHBOUR.source + '|$)');
const BLOCK_MATH_RULE = /^(\${1,2})\n((?:\\[^]|[^\\])+?)\n\1(?:\n|$)/;
function mathStart(src) {
  for (let i = src.indexOf('$'); i !== -1; i = src.indexOf('$', i)) {
    const prev = i === 0 ? ' ' : src.charAt(i - 1);
    if ((prev === ' ' || CJK_MATH_NEIGHBOUR.test(prev)) && INLINE_MATH_RULE.test(src.slice(i))) return i;
    while (src.charAt(++i) === '$');
  }
  return undefined;
}
const startsAt = (c) => (src) => { const i = src.indexOf(c); return i < 0 ? undefined : i; };
const asSource = (name, level, rule, start) => ({
  name, level, start,
  tokenizer(src) { const m = rule.exec(src); return m ? { type: name, raw: m[0] } : undefined; },
  renderer: (token) => '\u0001' + Array.from(token.raw.trim(), (c) => c.codePointAt(0).toString(36)).join('-') + '\u0001',
});
// A subscript or a superscript reads as its text, which is inline Markdown too:
// `~x\~` and `~x\\~` are one `x\`.
const script = (name, tag, rule, c) => ({
  name, level: 'inline', start: startsAt(c),
  tokenizer(src) {
    const m = rule.exec(src);
    return m ? { type: name, raw: m[0], tokens: this.lexer.inlineTokens(m[1]) } : undefined;
  },
  renderer(token) { return '<' + tag + ' data-c="' + c + '">' + this.parser.parseInline(token.tokens) + '</' + tag + '>'; },
});
// Whether `md` (`$…$`; with `block`, the `$$` lines and what is between them)
// is one formula once it is in the file: a trailing `\` or a `$` of its own
// would end it elsewhere and take the text around it along.
function readsAsFormula(md, block) {
  const m = (block ? BLOCK_MATH_RULE : INLINE_MATH_RULE).exec(md);
  return !!m && m[0] === md && (block || !/\$/.test(m[2].replace(/\\./g, '')));
}

let parser; // undefined: not looked up yet; null: none available
function getParser() {
  if (parser !== undefined) return parser;
  let lib = null;
  if (typeof module === 'object' && module.exports && typeof require === 'function') lib = require('marked');
  else if (typeof self !== 'undefined' && self.marked) lib = self.marked;
  const m = lib && typeof lib.Marked === 'function' ? new lib.Marked({ gfm: true, breaks: false }) : null;
  if (m) {
    m.use({ extensions: [asSource('inlineKatex', 'inline', INLINE_MATH_RULE, mathStart),
      asSource('blockKatex', 'block', BLOCK_MATH_RULE), asSource('citation', 'inline', /^\[\[([^\]\n]+)\]\]/),
      script('subscript', 'sub', /^~(?=\S)([^~\s\n]+)~/, '~'), script('superscript', 'sup', /^\^(?=\S)([^^\s\n]+)\^/, '^')] });
  }
  parser = m ? (s) => m.parse(s) : null;
  return parser;
}

const REFS = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
let area = null;
function decodeRef(ref) {
  if (typeof document !== 'undefined' && document.createElement) {
    area = area || document.createElement('textarea');
    area.innerHTML = ref;
    return area.value;
  }
  const m = /^&(?:#(\d+)|#[xX]([0-9a-fA-F]+)|(\w+));$/.exec(ref);
  if (m && m[3]) return REFS[m[3]] || '\u0000' + ref; // unknown here: like nothing else
  if (!m) return ref;
  const n = m[1] ? parseInt(m[1], 10) : parseInt(m[2], 16);
  return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ref;
}
const SAME_TAG = { b: 'strong', i: 'em', s: 'del', strike: 'del' }; // any other name: itself, in lower case
// A tag by its mark, unless it closes one opened by the other spelling:
// `**A</b> and <b>B**` is not two bold words. `open`: the marks open so far.
function oneMark(tag, open) {
  const m = /^<(\/?)(b|i|s|strike|strong|em|del|sub|sup)(?=[\s>])/i.exec(tag);
  if (!m) return tag;
  const name = m[2].toLowerCase();
  if (!m[1]) open.push(name);
  else if (open[open.length - 1] !== name) return tag;
  else open.pop();
  return '<' + m[1] + (SAME_TAG[name] || name) + tag.slice(m[0].length);
}
// The text's HTML with one spelling per character and per mark. A line that
// looks like a definition (`[^1]: note`) is read as text: marked would drop it.
function reading(parse, text, defs) {
  const own = text.replace(/^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)\[(?=[^\]\n]*\]:)/gm, '$1\\[');
  const open = [];
  return parse(own + (defs ? '\n\n' + defs : '')).replace(/<!--[\s\S]*?-->/g, '').split(/(<[^>]*>)/).map((part, i) => (i % 2
    ? oneMark(part, open)
    : part.replace(/&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z]\w*);/g, decodeRef).replace(/&/g, '&amp;').replace(/</g, '&lt;'))).join('');
}

// An escape, a character reference, a comment, a citation, a formula and a
// word are one token each.
const TOKENS = /<!--[\s\S]*?-->|\[\[[^\]\n]+\]\]|\\[^\w\s]|&#?\w+;|[ \t]+|[A-Za-z0-9]+|[\s\S]/u;
function tokensOf(text) {
  const out = [];
  const re = new RegExp(TOKENS.source, 'gu');
  while (re.lastIndex < text.length) {
    const at = re.lastIndex;
    const math = text[at] === '$' && !(at && /[\w$]/.test(text[at - 1])) ? INLINE_MATH_RULE.exec(text.slice(at)) : null;
    if (math) re.lastIndex = at + math[0].length;
    out.push(math ? math[0] : re.exec(text)[0]);
  }
  return out;
}
const MAX_CELLS = 4e6;    // of the comparison table
const MAX_READ = 3e6;     // characters parsed for one text
const MAX_TOGETHER = 8;   // differences that only read the same together (`[` and `](…)`)

// `\]` and `]`, `&lt;` and `<`, `_` and `*`: one thing, spelled in two ways.
function plain(tok) {
  if (tok === '_') return '*';
  if (tok.length === 2 && tok[0] === '\\') return tok[1];
  return tok.length > 2 && tok[0] === '&' ? decodeRef(tok) : tok;
}
// Where the two token lists differ: [{ s0, s1, t0, t1 }], or null (too long).
// One character in two spellings is a difference of its own.
function differences(s, t) {
  let a = 0;
  while (a < s.length && a < t.length && s[a] === t[a]) a++;
  let z = 0;
  while (z < s.length - a && z < t.length - a && s[s.length - 1 - z] === t[t.length - 1 - z]) z++;
  const n = s.length - a - z;
  const m = t.length - a - z;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;
  const w = m + 1;
  const sp = s.slice(a, a + n).map(plain);
  const tp = t.slice(a, a + m).map(plain);
  const best = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      best[i * w + j] = sp[i] === tp[j] ? best[(i + 1) * w + j + 1] + 1
        : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
    }
  }
  const out = [];
  let open = null;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && sp[i] === tp[j]) {
      if (s[a + i] !== t[a + j]) out.push({ s0: a + i, s1: a + i + 1, t0: a + j, t1: a + j + 1 });
      open = null;
      i++;
      j++;
      continue;
    }
    if (!open) out.push(open = { s0: a + i, t0: a + j });
    if (j >= m || (i < n && best[(i + 1) * w + j] >= best[i * w + j + 1])) i++;
    else j++;
    open.s1 = a + i;
    open.t1 = a + j;
  }
  out.forEach((d) => {
    if (d.s1 === undefined) d.s1 = d.s0;
    if (d.t1 === undefined) d.t1 = d.t0;
  });
  return [].concat(...out.map((d) => linkApart(d, t, s)));
}
// Words typed right after a link that was written out, or right before it, are
// a difference of their own: `](address)` + ` more`, `more ` + `[`. So is a
// comment that went along with the text beside it: nobody saw it go.
function linkApart(d, t, s) {
  const note = d.t0 === d.t1 && d.s1 - d.s0 > 1 ? s.slice(d.s0, d.s1).findIndex((x) => x.startsWith('<!--')) : -1;
  if (note !== -1) {
    const at = d.s0 + note;
    const part = (s0, s1) => ({ s0, s1, t0: d.t0, t1: d.t0 });
    return (note ? [part(d.s0, at)] : []).concat(part(at, at + 1), at + 1 < d.s1 ? linkApart(part(at + 1, d.s1), t, s) : []);
  }
  const own = t.slice(d.t0, d.t1);
  // The words on its two sides are one word now: it stands where they meet.
  const pair = /^([^\s<]*)[ \t]*(<!--[\s\S]*?-->)[ \t]*([^\s<]*)$/.exec(s.slice(d.s0, d.s1).join(''));
  if (pair && own.length && own.join('') === pair[1] + pair[3]) return [Object.assign(d, { as: pair.slice(1).join('') })];
  const end = (own[0] === ']' && own[1] === '(') || (own[0] === '(' && t[d.t0 - 1] === ']') ? own.indexOf(')') + 1 : 0;
  if (end > 0 && end < own.length) {
    return [{ s0: d.s0, s1: d.s1, t0: d.t0, t1: d.t0 + end },
      ...linkApart({ s0: d.s1, s1: d.s1, t0: d.t0 + end, t1: d.t1 }, t, s)];
  }
  if (own.length > 1 && own[own.length - 1] === '[') {
    return [{ s0: d.s0, s1: d.s0, t0: d.t0, t1: d.t1 - 1 }, { s0: d.s0, s1: d.s1, t0: d.t1 - 1, t1: d.t1 }];
  }
  return [d];
}

const count = (text, piece) => text.split(piece).length - 1;
// Per token: does it stand in its line's indent, quote mark, list marker,
// checkbox or heading mark? Those are the structure's, never put back.
function inMarker(tokens) {
  const text = tokens.join('');
  const re = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)(?:(?<!\t)\[[ xX]\](?: [ \t]*|$))?)*(?:#{1,6}(?:[ \t]+|$))?/gm;
  const till = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    till.push([m.index, m.index + m[0].length]);
    if (!m[0]) re.lastIndex++;
  }
  let at = 0;
  let k = 0;
  return tokens.map((tok) => {
    while (k < till.length - 1 && till[k + 1][0] <= at) k++;
    const inside = till.length > 0 && at >= till[k][0] && at < till[k][1];
    at += tok.length;
    return inside;
  });
}
// Nothing shows a comment, so the reading says nothing about one: each comment
// the text has stays, and none is written more often than either side has it.
function commentsKept(out, text, source) {
  const list = (x) => x.match(/<!--[\s\S]*?-->/g) || [];
  const times = (l, c) => l.filter((x) => x === c).length;
  const [o, t, s] = [list(out), list(text), list(source)];
  return t.every((c) => times(o, c) >= times(t, c)) && o.every((c) => times(o, c) <= Math.max(times(t, c), times(s, c)));
}
// `text` with every line's common indent taken off: four spaces would be code.
function dedent(text) {
  const ls = text.split('\n');
  const pad = Math.min(...ls.filter((l) => l.trim()).map((l) => /^ */.exec(l)[0].length));
  return pad > 0 && pad < Infinity ? ls.map((l) => l.slice(pad)).join('\n') : text;
}

// `text` (what the editor wrote for an edited text) with the spelling of
// `source` (the lines or the cell it replaces) wherever that reads the same.
// It keeps its number of lines. `defs`: the document's link definitions.
function keepSpelling(source, text, defs) {
  if (typeof source !== 'string' || !source.trim() || !text || source === text) return text;
  const parse = getParser();
  if (!parse) return text;
  const s = tokensOf(source);
  const t = tokensOf(text);
  const all = differences(s, t);
  if (!all) return text;
  const sMark = inMarker(s);
  const tMark = inMarker(t);
  all.forEach((d) => {
    d.s = d.as || s.slice(d.s0, d.s1).join('');
    d.t = t.slice(d.t0, d.t1).join('');
    const both = d.s + d.t;
    // Spaces at either end of a line read as nothing: whether they stay is the edit's.
    const edge = [[s, sMark, d.s0, d.s1], [t, tMark, d.t0, d.t1]].some(([l, mark, from, to]) =>
      from === 0 || l[from - 1] === '\n' || mark[from - 1] || to >= l.length || l[to] === '\n');
    // An escape a line start asked for (`\## x`) goes once nothing asks for it.
    const starts = d.s === '\\' + d.t && /(?:^|\n)[ \t>]*\d*$/.test(t.slice(0, d.t0).join('').slice(-80));
    d.fixed = starts || count(d.s, '\n') !== count(d.t, '\n') || (!both.trim() && edge) ||
      sMark.slice(d.s0, d.s1).some(Boolean) || tMark.slice(d.t0, d.t1).some(Boolean);
  });
  const write = (kept) => {
    let out = '';
    let at = 0;
    all.forEach((d, i) => {
      out += t.slice(at, d.t0).join('') + (kept.has(i) ? d.s : d.t);
      at = d.t1;
    });
    return out + t.slice(at).join('');
  };
  const want = reading(parse, dedent(text), defs);
  let budget = MAX_READ;
  const same = (kept) => {
    const out = write(kept);
    budget -= out.length + 200;
    return count(out, '[[') === count(text, '[[') && commentsKept(out, text, source) && reading(parse, dedent(out), defs) === want;
  };
  let kept = new Set();
  for (let i = 0; i < all.length && budget > 0; i++) {
    for (let k = 1; k <= MAX_TOGETHER && i + k <= all.length && !all[i + k - 1].fixed && budget > 0; k++) {
      const next = new Set(kept);
      for (let q = i; q < i + k; q++) next.add(q);
      if (same(next)) { kept = next; i += k - 1; break; }
    }
  }
  return write(kept);
}

// The document's link definitions, for keepSpelling().
function linkDefs(lines) {
  // One inside an item or a quote counts for the whole document as well.
  return lines.map((l) => l.replace(/^[ \t>]+/, '')).filter((l) => /^\[(?!\^)[^\]]+\]:[ \t]*\S/.test(l)).join('\n');
}

return { keepSpelling, linkDefs, readsAsFormula };
});
