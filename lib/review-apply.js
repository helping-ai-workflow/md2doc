'use strict';
// 套用: a reviewer's 建議改成 in place of the words it was written on
// (docs/claude/review.md, 套用). Pure, node only. What is written is read again
// before it is offered: the block has to say exactly what was asked for, with
// everything beside it as it was. Nothing that fails this is ever written.
const { readDocument, squeeze, OBJ } = require('./review-text.js');
const { escapeText, escapeBlockStarts } = require('./editor/inline-md.js');

const SPACE = /^\s$/;
const TOKENS = 3000;     // longer texts are replaced as a whole
const MARKS = '*_~`^';

// The words of text[i .. j) with the white space between them, each with its
// source. A space that cannot be taken out on its own has at -1; 'end' is the end
// of a block, a cell or an item.
function wordsOf(doc, i, j) {
  const out = [];
  for (let k = i; k < j; k++) {
    const u = doc.units[k];
    if (k > i) {
      const before = doc.units[k - 1];
      if (/\bpre\b/.test(before.fmt) && /\bpre\b/.test(u.fmt)) {
        for (let at = before.end; at < u.at; at++) out.push({ c: doc.src[at], at, end: at + 1, fmt: u.fmt });
      } else {
        const gap = gapOf(doc, k);
        if (gap) out.push(gap);
      }
    }
    // an entity of two characters, a front-matter key's label: one source for several
    const shared = (k > 0 && doc.units[k - 1].at === u.at) || (k + 1 < doc.units.length && doc.units[k + 1].at === u.at);
    const drawn = doc.text[k] === OBJ && /^\$(\S)\$$/.exec(doc.src.slice(u.at, u.end));
    out.push({ c: doc.text[k], letter: drawn ? drawn[1] : '', at: shared ? -1 : u.at, end: u.end, fmt: u.fmt });
  }
  return out;
}
function gapOf(doc, k) {
  const a = doc.units[k - 1];
  const b = doc.units[k];
  if (a.at < 0 || b.at < 0 || a.end > b.at) return null;
  const src = doc.src.slice(a.end, b.at);
  if (!/\s/.test(src)) return null;
  const m = /^([^\s]*?)([ \t]+)([*_~`^[\]!\\<]*)$/.exec(src);
  if (m && !/\bcell\b/.test(a.fmt) === !/\bcell\b/.test(b.fmt) && !src.includes('|')) {
    const at = a.end + m[1].length;
    return { c: ' ', at, end: at + m[2].length, fmt: m[1] ? b.fmt : a.fmt };
  }
  // a wrapped line, in a paragraph, an item or a quote
  if (/^[^\s|]*(?:\\| *)\n[ \t>]*[*_~`^[\]!<]*$/.test(src)) return { c: '\n', at: -1, end: -1, fmt: '', wrap: true };
  return { c: '\n', at: -1, end: -1, fmt: '', stop: true };
}

// The suggestion as it will be read: white space as one space or line end, and
// `words` between backticks as code.
function wordsAsked(text, asCode) {
  const out = [];
  const put = (s, code) => { for (const c of s) out.push({ c, code }); };
  if (asCode) { // inside a code block everything is meant as it is typed
    put(String(text).replace(/\r\n?/g, '\n').replace(/^\n+|\s+$/g, ''), false);
    return out;
  }
  const clean = String(text).replace(/\r\n?/g, '\n').trim().replace(/[^\S\n]*\n\s*/g, '\n').replace(/[^\S\n]+/g, ' ');
  let from = 0;
  const CODE = /`([^`\n]+)`/g;
  for (let m = CODE.exec(clean); m; m = CODE.exec(clean)) {
    put(clean.slice(from, m.index), false);
    put(m[1].trim(), true);
    from = m.index + m[0].length;
  }
  put(clean.slice(from), false);
  return out;
}

// A formula of one letter ($W$) is that letter to whoever types the suggestion.
const alike = (o, n) => o.c === n.c || (o.letter && o.letter === n.c) ? !(n.code && !/\b(?:code|pre)\b/.test(o.fmt)) : !/\bpre\b/.test(o.fmt) && SPACE.test(o.c) && SPACE.test(n.c);
const WORD = /[A-Za-z0-9_\u00C0-\u024F]/;
function tokens(list) { // [from, to) of every word; a character of its own otherwise
  const out = [];
  for (let i = 0; i < list.length;) {
    let j = i + 1;
    if (WORD.test(list[i].c)) while (j < list.length && WORD.test(list[j].c)) j++;
    out.push([i, j]);
    i = j;
  }
  return out;
}

// What differs, as [oldFrom, oldTo, newFrom, newTo]: in one piece …
function onePiece(old, want) {
  let p = 0;
  while (p < old.length && p < want.length && alike(old[p], want[p])) p++;
  let s = 0;
  while (s < old.length - p && s < want.length - p && alike(old[old.length - 1 - s], want[want.length - 1 - s])) s++;
  return [[p, old.length - s, p, want.length - s]];
}
// … or word by word.
function wordByWord(old, want) {
  const a = tokens(old);
  const b = tokens(want);
  if (a.length * b.length > TOKENS * TOKENS || !a.length || !b.length) return null;
  const eq = (x, y) => {
    if (x[1] - x[0] !== y[1] - y[0]) return false;
    for (let k = 0; k < x[1] - x[0]; k++) if (!alike(old[x[0] + k], want[y[0] + k])) return false;
    return true;
  };
  const w = b.length + 1;
  const len = new Uint16Array((a.length + 1) * w);
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) len[i * w + j] = eq(a[i], b[j]) ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
  if (len[0] * 2 < a.length) return null; // another sentence: its words in common are chance
  const out = [];
  let i = 0;
  let j = 0;
  const at = (l, k, all) => (k < l.length ? l[k][0] : all.length);
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && eq(a[i], b[j])) { i++; j++; continue; }
    const i0 = i;
    const j0 = j;
    while ((i < a.length || j < b.length) && !(i < a.length && j < b.length && eq(a[i], b[j]))) {
      if (j >= b.length || (i < a.length && len[(i + 1) * w + j] >= len[i * w + j + 1])) i++; else j++;
    }
    out.push([at(a, i0, old), at(a, i, old), at(b, j0, want), at(b, j, want)]);
  }
  return out;
}

// New words as Markdown, for a spot that stands in `fmt`.
function written(list, fmt, type, atStart) {
  const text = list.map((n) => n.c).join('');
  if (/\bpre\b/.test(fmt)) return type === 'code' || !text.includes('\n') ? text : null;
  if (text.includes('\n')) return null;
  const cell = (s) => (/\bcell\b/.test(fmt) ? s.replace(/\|/g, '\\|') : s);
  if (/\bcode\b/.test(fmt) || type === 'frontMatter') return cell(text);
  let out = '';
  for (let i = 0; i < list.length;) {
    let j = i;
    while (j < list.length && list[j].code === list[i].code) j++;
    const s = text.slice(i, j);
    out += list[i].code ? '`' + s + '`' : escapeText(s).replace(/\$/g, '\\$');
    i = j;
  }
  return cell(atStart ? escapeBlockStarts(out) : out);
}

// The places one change can be written at, the plainest first: { from, to, text }.
function waysOf(doc, old, want, hunk, type, span) {
  const [a, b, c, d] = hunk;
  const gone = old.slice(a, b);
  const text = want.slice(c, d);
  if (gone.some((o) => o.at < 0 || o.stop) || gone.some((o) => o.c === OBJ)) return [];
  const src = doc.src;
  const ways = [];
  const add = (from, to, fmt) => {
    const t = written(text, fmt, type, from === span.at || /^[\s>*+\-\d.)[\]xX]*$/.test(src.slice(src.lastIndexOf('\n', from - 1) + 1, from)));
    if (t !== null && from >= span.at && to <= span.end) ways.push({ from, to, text: t });
  };
  if (!gone.length) {
    const before = old[a - 1];
    const after = old[a];
    const spots = [];
    if (before && before.at >= 0) spots.push([before.end, before.fmt]);
    if (after && after.at >= 0) spots.push([after.at, after.fmt]);
    spots.sort((x, y) => x[1].length - y[1].length);
    spots.forEach(([at, fmt]) => add(at, at, fmt));
    return ways;
  }
  const from = gone[0].at;
  const to = gone[gone.length - 1].end;
  const fmt = gone.every((o) => o.fmt === gone[0].fmt) ? gone[0].fmt : common(gone.map((o) => o.fmt));
  let left = from;
  let right = to;
  while (left > span.at && MARKS.includes(src[left - 1])) left--;
  while (right < span.end && MARKS.includes(src[right])) right++;
  add(from, to, fmt);
  if (left < from) add(left, to, fmt);
  if (right > to) add(from, right, fmt);
  if (left < from && right > to) add(left, right, outer(fmt));
  return ways;
}
const common = (all) => { let p = all[0].split(' '); for (const f of all) { const q = f.split(' '); let n = 0; while (n < p.length && n < q.length && p[n] === q[n]) n++; p = p.slice(0, n); } return p.join(' '); };
const outer = (fmt) => fmt.split(' ').slice(0, -1).join(' ');

// The stretch of source a change of text[i .. i + length) has to be read again in:
// { at, end, from, to, lead } (`lead`: a table's header, which its rows need to be
// rows). One row or item of a long table or list, not all of it, or its comments take
// seconds after every edit. Null when it is in no block.
function stretchOf(doc, i, length) {
  const first = doc.blocks.find((b) => b.to > i);
  const last = doc.blocks.find((b) => b.to >= i + length);
  if (!first || !last) return null;
  const parts = first === last && first.parts;
  const a = parts && parts.find((p) => p.to > i);
  const b = parts && parts.find((p) => p.to >= i + length);
  if (!a || !b) return { at: first.at, end: last.end, from: first.from, to: last.to, lead: '', type: first.type };
  const top = parts[0];
  return { at: a.at, end: b.end, from: a.from, to: b.to, lead: first.type === 'table' && a !== top ? doc.src.slice(top.at, top.end) + '\n' : '', type: first.type };
}

// planOf(doc, i, length, suggest) -> [{ from, to, text }] in doc.src, in order, or
// null: nothing to change, or no way to write it that is certain.
function planOf(doc, i, length, suggest) {
  if (i < 0 || !String(suggest || '').trim()) return null;
  const want = wordsAsked(suggest, /\bpre\b/.test(doc.units[i].fmt));
  const span = stretchOf(doc, i, length);
  if (!span) return null;
  const old = wordsOf(doc, i, i + length);
  const { type, lead } = span;
  const was = readDocument(lead + doc.src.slice(span.at, span.end));
  const own = was.text.length - (span.to - span.from); // what the lead says
  if (own < 0 || was.text.slice(own) !== doc.text.slice(span.from, span.to)) return null; // does not read alone as it does in place
  if (old.some((o) => o.letter)) { // the letter of a formula that stays is the formula
    for (const [a, b, c, d] of [onePiece(old, want)[0]]) {
      for (let k = 0; k < a; k++) if (old[k].letter && want[k].c !== OBJ) want[k] = { c: OBJ, code: false };
      for (let k = 0; k < old.length - b; k++) if (old[b + k].letter && want[d + k].c !== OBJ) want[d + k] = { c: OBJ, code: false };
      if (want.slice(c, d).some((n) => n.c === OBJ)) return null;
    }
  }
  const wanted = (w) => w.map((n) => (SPACE.test(n.c) ? ' ' : n.c)).join('');

  if (wanted(old) === wanted(want) && want.every((n, k) => !n.code || alike(old[k], n))) return null;

  const reads = (edits, now) => { // what the block says with these edits, against `now`
    let src = doc.src.slice(span.at, span.end);
    for (const e of edits.slice().reverse()) src = src.slice(0, e.from - span.at) + e.text + src.slice(e.to - span.at);
    const is = readDocument(lead + src);
    const said = squeeze(now.map((n) => n.c).join(''));
    const at = own + i - span.from;
    const rest = was.text.length - at - length;
    if (is.shape !== was.shape || is.blocks.length !== was.blocks.length) return false;
    if (is.text !== was.text.slice(0, at) + said + was.text.slice(at + length)) return false;
    for (let k = 0; k < at; k++) if (is.units[k].fmt !== was.units[k].fmt) return false;
    for (let k = 1; k <= rest; k++) if (is.units[is.units.length - k].fmt !== was.units[was.units.length - k].fmt) return false;
    if (/\bpre\b/.test(old[0].fmt)) return true; // written as it was asked for
    const shown = wordsOf(is, at, at + said.length);
    return wanted(shown) === wanted(now) && now.every((n, k) => !n.code || /\b(?:code|pre)\b/.test(shown[k].fmt));
  };

  const whole = [[0, old.length, 0, want.length]];
  const one = onePiece(old, want);
  const [a0, b0] = one[0];
  const mixed = old.slice(a0, b0).some((o) => o.fmt !== old[a0].fmt); // formatting would go that need not
  const words = wordByWord(old, want);
  for (const hunks of mixed ? [words, one, whole] : [one, words, whole]) {
    if (!hunks || !hunks.length || (hunks.length === 1 && hunks[0][0] === hunks[0][1] && hunks[0][2] === hunks[0][3])) continue;
    const edits = [];
    for (const h of hunks) {
      // this change alone, with the rest of the quote as it is
      const now = old.slice(0, h[0]).map(plain).concat(want.slice(h[2], h[3]), old.slice(h[1]).map(plain));
      const way = waysOf(doc, old, want, h, type, span).find((w) => hunks.length > 1 || reads([w], now));
      if (!way) break;
      edits.push(way);
    }
    if (edits.length === hunks.length && edits.every((e, k) => !k || edits[k - 1].to <= e.from) && reads(edits, want)) return edits;
  }
  return null;
}
const plain = (o) => ({ c: o.c, code: false });

// The same as whole lines, for the edit page: lines startLine .. endLine (0-based,
// both included) become `after`.
function linesOfPlan(doc, edits) {
  const from = edits[0].from;
  const to = edits[edits.length - 1].to;
  const start = doc.src.lastIndexOf('\n', from - 1) + 1;
  let end = doc.src.indexOf('\n', to);
  if (end < 0) end = doc.src.length;
  let after = doc.src.slice(start, end);
  for (const e of edits.slice().reverse()) after = after.slice(0, e.from - start) + e.text + after.slice(e.to - start);
  const startLine = doc.src.slice(0, start).split('\n').length - 1;
  const before = doc.src.slice(start, end).split('\n');
  return { startLine, endLine: startLine + before.length - 1, before, after: after.split('\n') };
}

// The words as a person reads them, for a card.
function quoteOf(doc, i, length) {
  return wordsOf(doc, i, i + length).map((o) => (o.c === OBJ ? '' : o.c)).join('').replace(/ {2,}/g, ' ').trim();
}

module.exports = { planOf, stretchOf, linesOfPlan, quoteOf };
