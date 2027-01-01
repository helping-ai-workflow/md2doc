'use strict';
// Where a place in the text that was sent stands in the text as it is now
// (docs/claude/review.md, "Finding the place again"). Pure, node only. One rule
// above all others: -1 (「原文已修改」) whenever it is not certain, so a comment
// is never shown on other words than the ones it was written on.
const { OBJ } = require('./review-text.js');
const places = require('./review-place.js');

const LCS_CELLS = 4e6;   // larger than this, a stretch of changed lines is not compared line by line
const NEAR = 8;          // characters beside a quote that have to be the same, on one side
const ALONE = 12;        // a quote this long that occurs once needs nothing beside it
const FAR = 20;          // the same for one that is not where it was

// The same characters, and for a picture, a diagram or a formula the same source.
function same(a, i, b, j, length) {
  if (a.text.substr(i, length) !== b.text.substr(j, length)) return false;
  for (let k = 0; k < length; k++) if (a.text[i + k] === OBJ && drawing(a, i + k) !== drawing(b, j + k)) return false;
  return true;
}
function drawing(doc, i) {
  const u = doc.units[i];
  return u.at < 0 ? '' : doc.src.slice(u.at, u.end).replace(/\s+$/gm, '');
}

// The lines of the source that show something: { from, to } in the text, and what
// they say. Emphasis, a list's marker and white space are no part of it.
function linesOf(doc) {
  if (doc.lines) return doc.lines;
  const lines = [];
  let end = -1; // in the source, of the line being read
  doc.units.forEach((u, i) => {
    if (!lines.length || u.at >= end) {
      lines.push({ from: i, to: i, says: '', kind: kindAt(doc.src, u.at) });
      const nl = doc.src.indexOf('\n', Math.max(u.at, u.end - 1));
      end = nl < 0 ? Infinity : nl;
    }
    const l = lines[lines.length - 1];
    l.to = i + 1;
    l.says += doc.text[i] === OBJ ? OBJ + drawing(doc, i) + OBJ : doc.text[i];
  });
  doc.lines = lines;
  return lines;
}

// What a line is when it is a whole block by itself: 'item', 'heading', 'row',
// 'text', each with the quotes it stands in; '' for a part of something longer.
const PLAIN = /^[\s>]*(?![\s>]|[-*+]\s|\d+[.)]\s|#{1,6}\s|\|)/;
const lineEnd = (src, at) => { const k = src.indexOf('\n', at); return k < 0 ? src.length : k; }; // the source is long: never a copy of it per line
function kindAt(src, at) {
  if (at < 0) return '';
  const from = src.lastIndexOf('\n', at - 1) + 1;
  const to = lineEnd(src, at);
  const line = src.slice(from, to);
  const own = line.replace(/^[\s>]*/, '');
  const kind = /^([-*+]|\d+[.)])\s/.test(own) ? 'item' : /^#{1,6}\s/.test(own) ? 'heading' : own[0] === '|' ? 'row' : 'text';
  const plain = (l) => /[^\s>]/.test(l) && PLAIN.test(l);
  if (kind === 'text' && from && /[^\s>]/.test(src.slice(src.lastIndexOf('\n', from - 2) + 1, from - 1))) return '';
  if ((kind === 'text' || kind === 'item') && to < src.length && plain(src.slice(to + 1, lineEnd(src, to + 1)))) return '';
  return kind + (line.match(/^[\s>]*/)[0].match(/>/g) || []).length;
}

// pairs[i] = the line of `b` that line i of `a` became, or -1.
function pairLines(a, b) {
  const pairs = new Array(a.length).fill(-1);
  (function go(a0, a1, b0, b1) {
    while (a0 < a1 && b0 < b1 && a[a0].says === b[b0].says) pairs[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1].says === b[b1 - 1].says) pairs[--a1] = --b1;
    if (a0 === a1 || b0 === b1) return;
    // the lines that occur once on both sides, in the longest order they keep
    const once = (l, from, to) => {
      const at = new Map();
      for (let i = from; i < to; i++) at.set(l[i].says, at.has(l[i].says) ? -1 : i);
      return at;
    };
    const inB = once(b, b0, b1);
    const both = [];
    once(a, a0, a1).forEach((i, says) => { if (i >= 0 && inB.get(says) >= 0) both.push([i, inB.get(says)]); });
    both.sort((x, y) => x[0] - y[0]);
    const kept = rising(both);
    if (kept.length) {
      let x = a0;
      let y = b0;
      for (const [i, j] of kept) { go(x, i, y, j); pairs[i] = j; x = i + 1; y = j + 1; }
      go(x, a1, y, b1);
      return;
    }
    const n = a1 - a0;
    const m = b1 - b0;
    if (n * m > LCS_CELLS) return;
    const w = m + 1;
    const len = new Uint32Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) len[i * w + j] = a[a0 + i].says === b[b0 + j].says ? len[(i + 1) * w + j + 1] + 1 : Math.max(len[(i + 1) * w + j], len[i * w + j + 1]);
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[a0 + i].says === b[b0 + j].says) pairs[a0 + i++] = b0 + j++;
      else if (len[(i + 1) * w + j] >= len[i * w + j + 1]) i++;
      else j++;
    }
  })(0, a.length, 0, b.length);
  return pairs;
}
function rising(list) { // longest run of pairs whose second number rises
  const tails = [];
  const prev = new Array(list.length).fill(-1);
  list.forEach((p, k) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[tails[mid]][1] < p[1]) lo = mid + 1; else hi = mid; }
    prev[k] = lo ? tails[lo - 1] : -1;
    tails[lo] = k;
  });
  const out = [];
  for (let k = tails.length ? tails[tails.length - 1] : -1; k >= 0; k = prev[k]) out.unshift(list[k]);
  return out;
}

function count(lines) {
  const n = new Map();
  for (const l of lines) n.set(l.says, (n.get(l.says) || 0) + 1);
  return n;
}

// carrier(sent, now) -> (index, length) => index in `now`, or -1.
function carrier(sent, now) {
  const a = linesOf(sent);
  const b = linesOf(now);
  const pairs = pairLines(a, b);
  const inA = count(a);
  const inB = count(b);
  const lineAt = (i) => {
    let lo = 0;
    let hi = a.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (a[mid].from <= i) lo = mid; else hi = mid - 1; }
    return lo;
  };
  const beside = (i, j, place) => { const n = places.around(now.text, j, place); return { n, b: Math.min(NEAR, place.before.length), a: Math.min(NEAR, place.after.length) }; };

  return (i, length) => {
    if (i < 0 || !length || i + length > sent.text.length) return -1;
    const first = lineAt(i);
    const last = lineAt(i + length - 1);

    // every line of it is still there, one after another
    let kept = pairs[first] >= 0;
    for (let l = first; l < last && kept; l++) kept = pairs[l + 1] === pairs[l] + 1;
    if (kept) {
      const at = b[pairs[first]].from + (i - a[first].from);
      // Of several lines that say the same, one may be gone: then which one is
      // left is told by its neighbours.
      const says = a[first].says;
      if (last === first && (inA.get(says) > 1 || inB.get(says) > 1)) {
        const p = pairs[first];
        const up = first === 0 ? p === 0 : pairs[first - 1] === p - 1 && p > 0;
        const down = first === a.length - 1 ? p === b.length - 1 : pairs[first + 1] === p + 1;
        const fewer = inB.get(says) < inA.get(says);
        if (fewer ? !(up && down) : !(up || down)) return -1;
      }
      return same(sent, i, now, at, length) ? at : -1;
    }

    // it was moved: its whole line, as it was, and there is one such line only
    const says = a[first].says;
    if (first === last && inA.get(says) === 1 && inB.get(says) === 1) {
      const to = b.find((l) => l.says === says);
      const at = to.from + (i - a[first].from);
      if (says.length >= ALONE || (a[first].kind && a[first].kind === to.kind)) return same(sent, i, now, at, length) ? at : -1;
    }

    const key = sent.text.substr(i, length);
    const place = places.placeAt(sent.text, i, length);
    place.key = key;
    place.after = sent.text.substr(i + length, places.AROUND);

    // its line was changed, elsewhere than in these words
    let p = first;
    let q = last;
    while (p > 0 && pairs[p - 1] < 0) p--;
    while (q < a.length - 1 && pairs[q + 1] < 0) q++;
    const from = a[p].from;
    const to = a[q].to;
    const nowFrom = p ? b[pairs[p - 1]].to : 0;
    const nowTo = q < a.length - 1 ? b[pairs[q + 1]].from : now.text.length;
    const there = nowTo > nowFrom ? places.occurrences(now.text.slice(nowFrom, nowTo), key) : [];
    if (key !== OBJ && there.length === 1 && places.occurrences(sent.text.slice(from, to), key).length === 1) {
      const at = nowFrom + there[0];
      const near = beside(i, at, place);
      const letters = key.split(OBJ).join('').length;
      if ((letters >= ALONE || (near.b && near.n[0] >= near.b) || (near.a && near.n[1] >= near.a)) && same(sent, i, now, at, length)) return at;
      return -1;
    }
    if (key === OBJ) { // a picture is known by its own source
      const here = there.map((j) => nowFrom + j).filter((j) => same(sent, i, now, j, 1));
      if (here.length === 1 && places.occurrences(sent.text.slice(from, to), OBJ).filter((j) => same(sent, i, sent, from + j, 1)).length === 1) return here[0];
    }
    if (there.length) return -1;

    // it was moved, and its line changed
    const all = places.occurrences(now.text, key).filter((j) => same(sent, i, now, j, length));
    const before = places.occurrences(sent.text, key).filter((j) => same(sent, i, sent, j, length));
    if (all.length !== 1 || before.length !== 1) return -1;
    if (key.indexOf(OBJ) >= 0 || key.length >= FAR) return all[0];
    const near = beside(i, all[0], place).n;
    return near[0] >= ALONE && near[1] >= ALONE ? all[0] : -1;
  };
}

// The same without the text that was sent: only what occurs once, with enough of
// it or of its neighbours to be sure.
function alone(now, place) {
  const all = places.occurrences(now.text, place.key);
  if (all.length !== 1 || place.key.indexOf(OBJ) >= 0) return -1;
  const n = places.around(now.text, all[0], place);
  return place.key.length >= FAR || (n[0] >= Math.min(ALONE, place.before.length) && n[1] >= Math.min(ALONE, place.after.length)) ? all[0] : -1;
}

module.exports = { carrier, alone, pairLines, linesOf };
