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

let parser; // undefined: not looked up yet; null: none available
function getParser() {
  if (parser !== undefined) return parser;
  let lib = null;
  if (typeof module === 'object' && module.exports && typeof require === 'function') lib = require('marked');
  else if (typeof self !== 'undefined' && self.marked) lib = self.marked;
  const m = lib && typeof lib.Marked === 'function' ? new lib.Marked({ gfm: true, breaks: false }) : null;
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
const SAME_TAG = { b: 'strong', i: 'em', s: 'del', strike: 'del' };
// The text's HTML with one spelling per character and per mark. A line that
// looks like a definition (`[^1]: note`) is read as text: marked would drop it.
function reading(parse, text, defs) {
  const own = text.replace(/^([ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*)\[(?=[^\]\n]*\]:)/gm, '$1\\[');
  return parse(own + (defs ? '\n\n' + defs : '')).replace(/ ?<!--[\s\S]*?-->/g, '').split(/(<[^>]*>)/).map((part, i) => (i % 2
    ? part.replace(/^(<\/?)(b|i|s|strike)(?=[\s>])/i, (m, a, name) => a + SAME_TAG[name.toLowerCase()])
    : part.replace(/&(?:#\d+|#[xX][0-9a-fA-F]+|[A-Za-z]\w*);/g, decodeRef).replace(/&/g, '&amp;').replace(/</g, '&lt;'))).join('');
}

// An escape, a character reference and a word are one token each.
const TOKENS = /\\[^\w\s]|&#?\w+;|[ \t]+|[A-Za-z0-9]+|[\s\S]/gu;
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
  return out;
}

const count = (text, piece) => text.split(piece).length - 1;
// Per token: does it stand in its line's indent, quote mark, list marker,
// checkbox or heading mark? Those are the structure's, never put back.
function inMarker(tokens) {
  const text = tokens.join('');
  const re = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|$)(?:\[[ xX]\](?:[ \t]+|$))?)*(?:#{1,6}(?:[ \t]+|$))?/gm;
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
  const s = source.match(TOKENS);
  const t = text.match(TOKENS);
  const all = differences(s, t);
  if (!all) return text;
  // The reader's own marks (`~sub~`, `^sup^`, `$formula$`, `[[citation]]`)
  // are not marked's: one alone is text, two may be a pair nobody can judge here.
  const lone = {};
  ['~', '^', '$'].forEach((c) => { lone[c] = count(source, c) === 1 && count(text, c) === 1; });
  const sMark = inMarker(s);
  const tMark = inMarker(t);
  all.forEach((d) => {
    d.s = s.slice(d.s0, d.s1).join('');
    d.t = t.slice(d.t0, d.t1).join('');
    const both = d.s + d.t;
    // Spaces at either end of a line read as nothing: whether they stay is the edit's.
    const edge = [[s, sMark, d.s0, d.s1], [t, tMark, d.t0, d.t1]].some(([l, mark, from, to]) =>
      from === 0 || l[from - 1] === '\n' || mark[from - 1] || to >= l.length || l[to] === '\n');
    // An escape a line start asked for (`\## x`) goes once nothing asks for it.
    const starts = d.s === '\\' + d.t && /(?:^|\n)[ \t>]*\d*$/.test(t.slice(0, d.t0).join('').slice(-80));
    d.fixed = starts || count(d.s, '\n') !== count(d.t, '\n') || (!both.trim() && edge) ||
      ['~', '^', '$'].some((c) => both.indexOf(c) !== -1 && !lone[c]) ||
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
  return lines.filter((l) => /^ {0,3}\[(?!\^)[^\]]+\]:[ \t]*\S/.test(l)).join('\n');
}

return { keepSpelling, linkDefs };
});
