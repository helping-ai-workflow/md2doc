'use strict';
// Two versions of one document compared (docs/claude/compare.md). Pure: two
// Markdown texts in, the list of changes out, each with its place on both sides
// and the one edit that puts the old words back; and the two documents as ONE
// list of marked tokens, the deleted parts in it, for lib/compare-page.js to draw.
// No DOM, no file, no clock.
//
// Blocks first, then words. What is compared is what a reader sees: a block's
// key is built from its inline tokens, so a paragraph wrapped elsewhere, the
// padding of a table, `*` for `-`, `__b__` for `**b**` or an anchor added by a
// reference make no difference. The marks go on the tokens of each side as that
// side reads them, never on a text made of both: every token is one that
// marked made out of a real version of the document.
const { marked } = require('marked');
require('./md2doc.js'); // md2doc's own inline syntax, installed on marked (formulas, sub / sup, citations)
const captions = require('./captions.js');
const numbering = require('./numbering.js');
const { lexDocument, parseDocument, atomsOf, tidyLine, noId } = require('./compare-read.js');

const NO_ASSETS = { keyOf: (side, href) => href };

// ── sequences ──

// The longest common run of two lists of keys, as pairs [i, j]. Equal ends are
// taken off first, then the keys found once on each side cut the middle up
// (patience), then a table, where it fits in memory; a middle that is still too
// large has no pairs.
const TABLE_CELLS = 4e6;
function commonPairs(a, b) {
  const out = [];
  const run = (a0, a1, b0, b1) => {
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) out.push([a0++, b0++]);
    const tail = [];
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) tail.push([--a1, --b1]);
    if (a0 < a1 && b0 < b1) middle(a0, a1, b0, b1);
    for (let i = tail.length - 1; i >= 0; i--) out.push(tail[i]);
  };
  const middle = (a0, a1, b0, b1) => {
    const seen = new Map();
    for (let i = a0; i < a1; i++) { const s = seen.get(a[i]); if (s) s.a = -1; else seen.set(a[i], { a: i, b: null }); }
    for (let j = b0; j < b1; j++) { const s = seen.get(b[j]); if (s) s.b = s.b === null ? j : -1; }
    const once = [];
    for (const s of seen.values()) if (s.a >= 0 && s.b !== null && s.b >= 0) once.push([s.a, s.b]);
    const anchors = once.length ? rising(once) : [];
    if (anchors.length) {
      let pa = a0;
      let pb = b0;
      for (const [i, j] of anchors) { run(pa, i, pb, j); out.push([i, j]); pa = i + 1; pb = j + 1; }
      run(pa, a1, pb, b1);
      return;
    }
    const n = a1 - a0;
    const m = b1 - b0;
    if (n * m > TABLE_CELLS) return;
    const t = new Uint32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * (m + 1) + j] = a[a0 + i] === b[b0 + j] ? t[(i + 1) * (m + 1) + j + 1] + 1
          : Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1]);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[a0 + i] === b[b0 + j]) { out.push([a0 + i, b0 + j]); i++; j++; }
      else if (t[(i + 1) * (m + 1) + j] >= t[i * (m + 1) + j + 1]) i++;
      else j++;
    }
  };
  run(0, a.length, 0, b.length);
  return out;
}
// The longest rising subsequence by the second number; `list` rises by the first.
function rising(list) {
  const tops = [];
  const back = new Array(list.length);
  list.forEach((p, k) => {
    let lo = 0;
    let hi = tops.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (list[tops[mid]][1] < p[1]) lo = mid + 1; else hi = mid; }
    back[k] = lo ? tops[lo - 1] : -1;
    tops[lo] = k;
  });
  const out = [];
  for (let k = tops.length ? tops[tops.length - 1] : -1; k >= 0; k = back[k]) out.push(list[k]);
  return out.reverse();
}

// How much of their words two blocks share, 0 to 1. Chinese counts in pairs of
// characters, the rest in words.
function bagOf(text) {
  const bag = new Map();
  let size = 0;
  const add = (w, n) => { bag.set(w, (bag.get(w) || 0) + n); size += n; };
  for (const m of text.matchAll(/[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]+|[\p{L}\p{N}_]+/gu)) {
    const w = m[0];
    if (/^[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff]/.test(w)) {
      if (w.length === 1) add(w, 1);
      for (let i = 0; i + 1 < w.length; i++) add(w.slice(i, i + 2), 1);
    } else add(w.toLowerCase(), Math.min(4, Math.ceil(w.length / 3)));
  }
  return { bag, size };
}
function alike(a, b) {
  const x = a.bag || (a.bag = bagOf(a.plain));
  const y = b.bag || (b.bag = bagOf(b.plain));
  if (!x.size && !y.size) return a.plain.trim() === b.plain.trim() ? 1 : 0;
  const [s, l] = x.bag.size < y.bag.size ? [x, y] : [y, x];
  let both = 0;
  for (const [w, n] of s.bag) both += Math.min(n, l.bag.get(w) || 0);
  return (2 * both) / (x.size + y.size);
}

// Two lists of nodes lined up: [[a, b]], either null. First what is the same,
// then what is the same but for its numbers, then what is alike enough to be
// the same thing changed.
const PAIR_CELLS = 60000;
const MANY_READS = 3e5; // characters read to check the edits of one text, one by one
function lineUp(A, B) {
  const rows = [];
  let pa = 0;
  let pb = 0;
  const gap = (a1, b1) => {
    const a = A.slice(pa, a1);
    const b = B.slice(pb, b1);
    if (!a.length || !b.length) { a.forEach((x) => rows.push([x, null])); b.forEach((y) => rows.push([null, y])); return; }
    let qa = 0;
    let qb = 0;
    for (const [i, j] of commonPairs(a.map((x) => x.soft), b.map((x) => x.soft)).concat([[a.length, b.length]])) {
      pairAlike(a.slice(qa, i), b.slice(qb, j), rows);
      if (i < a.length) rows.push([a[i], b[j]]);
      qa = i + 1;
      qb = j + 1;
    }
  };
  for (const [i, j] of commonPairs(A.map((x) => x.key), B.map((x) => x.key))) {
    gap(i, j);
    rows.push([A[i], B[j]]);
    pa = i + 1;
    pb = j + 1;
  }
  gap(A.length, B.length);
  return rows;
}
const PAIR_FROM = { h: 0.34, p: 0.34, item: 0.34, row: 0.3, table: 0.25, list: 0.2, quote: 0.25, code: 0.3, fig: 0.3, html: 0.3, fm: 0, fn: 0.3 };
function pairAlike(a, b, rows) {
  if (!a.length || !b.length) { a.forEach((x) => rows.push([x, null])); b.forEach((y) => rows.push([null, y])); return; }
  const n = a.length;
  const m = b.length;
  const worth = (x, y) => {
    if (x.raw && x.raw === y.raw) return 2; // what it is made of differs: a definition elsewhere
    if (x.kind !== y.kind) return 0;
    let s = alike(x, y);
    // The same name in front (a signal's row, `tx_data：…`) is the same thing.
    if (x.head && x.head === y.head) s = Math.max(s, 0.3) + 0.4;
    return s >= PAIR_FROM[x.kind] ? s + 0.01 : 0;
  };
  let pairs = [];
  if (n * m <= PAIR_CELLS) {
    const w = new Float64Array(n * m);
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) w[i * m + j] = worth(a[i], b[j]);
    const t = new Float64Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        const c = w[i * m + j];
        t[i * (m + 1) + j] = Math.max(t[(i + 1) * (m + 1) + j], t[i * (m + 1) + j + 1], c ? c + t[(i + 1) * (m + 1) + j + 1] : 0);
      }
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      const c = w[i * m + j];
      const here = t[i * (m + 1) + j];
      if (c && here === c + t[(i + 1) * (m + 1) + j + 1]) { pairs.push([i, j]); i++; j++; }
      else if (here === t[(i + 1) * (m + 1) + j]) i++;
      else j++;
    }
  } else {
    // Two long stretches with nothing the same in them: by their first words.
    const first = (x) => x.kind + ':' + (x.head || x.plain.trim().slice(0, 12));
    pairs = commonPairs(a.map(first), b.map(first));
  }
  // A drawing or a table alone of its kind on each side, between the same
  // neighbours, is the same one drawn anew, however little is left of it.
  let qa = 0;
  let qb = 0;
  for (const [i, j] of pairs.concat([[n, m]])) {
    const x = a.slice(qa, i);
    const y = b.slice(qb, j);
    let cut = null;
    for (const kind of ['fig', 'table']) {
      const xs = x.filter((k) => k.kind === kind);
      const ys = y.filter((k) => k.kind === kind);
      if (xs.length === 1 && ys.length === 1) { cut = [x.indexOf(xs[0]), y.indexOf(ys[0])]; break; }
    }
    const put = (p, q) => { p.forEach((k) => rows.push([k, null])); q.forEach((k) => rows.push([null, k])); };
    if (cut) {
      put(x.slice(0, cut[0]), y.slice(0, cut[1]));
      rows.push([x[cut[0]], y[cut[1]]]);
      put(x.slice(cut[0] + 1), y.slice(cut[1] + 1));
    } else put(x, y);
    if (i < n) rows.push([a[i], b[j]]);
    qa = i + 1;
    qb = j + 1;
  }
}

// ── words ──

// The differing runs of two lists of atoms: [{ o: [from, to], n: [from, to] }].
// What is left the same between two differences and is shorter than both is part
// of one change: 「固定為 115200」 → 「由 baud_div 設定」 is one, not four.
function wordRuns(A, B) {
  const pairs = commonPairs(A.map((x) => x.key), B.map((x) => x.key));
  const segs = []; // { eq, o, n } in turn
  let i = 0;
  let j = 0;
  const diff = (i1, j1) => { if (i1 > i || j1 > j) segs.push({ eq: false, o: [i, i1], n: [j, j1] }); };
  for (const [x, y] of pairs) {
    diff(x, y);
    const last = segs[segs.length - 1];
    if (last && last.eq) { last.o[1] = x + 1; last.n[1] = y + 1; } else segs.push({ eq: true, o: [x, x + 1], n: [y, y + 1] });
    i = x + 1;
    j = y + 1;
  }
  diff(A.length, B.length);
  const size = (list, [from, to]) => { let s = 0; for (let k = from; k < to; k++) s += list[k].size; return s; };
  for (let again = true; again;) {
    again = false;
    for (let k = 1; k + 1 < segs.length; k++) {
      if (!segs[k].eq) continue;
      const before = segs[k - 1];
      const after = segs[k + 1];
      const same = size(A, segs[k].o);
      const least = (s) => Math.max(size(A, s.o), size(B, s.n));
      if (same && (same > 6 || same > least(before) || same > least(after))) continue;
      segs.splice(k - 1, 3, { eq: false, o: [before.o[0], after.o[1]], n: [before.n[0], after.n[1]] });
      again = true;
      k--;
    }
  }
  const runs = segs.filter((s) => !s.eq).map((s) => ({ o: s.o, n: s.n }));
  const total = size(A, [0, A.length]) + size(B, [0, B.length]);
  const changed = runs.reduce((s, r) => s + size(A, r.o) + size(B, r.n), 0);
  // Hardly a word left: one change, the whole text.
  if (runs.length > 1 && changed > total * 0.75) return { runs: [{ o: [0, A.length], n: [0, B.length] }], pairs: [] };
  const inRun = (k, side) => runs.some((r) => k >= r[side][0] && k < r[side][1]);
  return { runs, pairs: pairs.filter(([x, y]) => !inRun(x, 'o') && !inRun(y, 'n')) };
}

// Each run as a stretch of the two sources that can be exchanged and still be
// read the same: it takes in whole emphasis, links and tags, or stays inside
// one that is there on both sides.
function balance(A, B, found) {
  const pairs = found.pairs;
  const grown = [];
  for (const r of found.runs) {
    let run = { o: r.o.slice(), n: r.n.slice() };
    for (let guard = 0; guard < 200; guard++) {
      const a = straddle(A, run.o);
      const b = straddle(B, run.n);
      if (a || b) { run = grow(pairs, run, a || run.o, b || run.n, A, B); continue; }
      const ca = contexts(A, run.o);
      const cb = contexts(B, run.n);
      let fit = null;
      for (const x of ca) { for (const y of cb) if (x.sig === y.sig) { fit = [x, y]; break; } if (fit) break; }
      if (fit) { run.os = fit[0].s; run.oe = fit[0].e; run.ns = fit[1].s; run.ne = fit[1].e; break; }
      const deeper = (list, at) => {
        const c = at[0] < at[1] ? open(list, at).pop() : null;
        return c ? [Math.min(at[0], c.first), Math.max(at[1], c.last + 1)] : [Math.max(0, at[0] - 1), Math.min(list.length, at[1] + 1)];
      };
      run = grow(pairs, run, deeper(A, run.o), deeper(B, run.n), A, B);
    }
    if (run.os === undefined) return null;
    const last = grown[grown.length - 1];
    if (last && (run.o[0] < last.o[1] || run.n[0] < last.n[1] || (run.o[0] === last.o[0] && run.n[0] === last.n[0]))) {
      // Two that grew into each other.
      grown.pop();
      const both = balance(A, B, { runs: [{ o: [Math.min(last.o[0], run.o[0]), Math.max(last.o[1], run.o[1])], n: [Math.min(last.n[0], run.n[0]), Math.max(last.n[1], run.n[1])] }], pairs });
      if (!both) return null;
      grown.push(both[0]);
    } else grown.push(run);
  }
  return grown;
}
// The marks an atom range is inside of and does not cover.
const open = (list, [i, j]) => list[i].marks.filter((c) => c.first < i || c.last >= j);
function straddle(list, [i, j]) {
  let from = i;
  let to = j;
  for (let k = i; k < j; k++) {
    for (const c of list[k].marks) {
      if (c.first >= i && c.last < j) continue;
      for (let q = i; q < j; q++) if (!list[q].marks.includes(c)) { from = Math.min(from, c.first); to = Math.max(to, c.last + 1); break; }
    }
  }
  return from === i && to === j ? null : [from, to];
}
// The run over more atoms: as far as the next ones that are the same on both sides.
function grow(pairs, run, o, n, A, B) {
  const lo = pairs.filter(([x, y]) => x < Math.min(o[0], run.o[0]) && y < Math.min(n[0], run.n[0])).pop();
  const hi = pairs.find(([x, y]) => x >= Math.max(o[1], run.o[1]) && y >= Math.max(n[1], run.n[1]));
  return { o: [lo ? lo[0] + 1 : 0, hi ? hi[0] : A.length], n: [lo ? lo[1] + 1 : 0, hi ? hi[1] : B.length] };
}
const sigOf = (marks) => marks.map((c) => c.sig).join('\u0001');
// Where the run can stand in its source: [{ sig, s, e }], the marks around it.
function contexts(list, [i, j]) {
  if (i < j) {
    const around = open(list, [i, j]);
    const a = list[i].marks[around.length];
    const z = list[j - 1].marks[around.length];
    return [{ sig: sigOf(around), s: a ? a.cs : list[i].s, e: z ? z.ce : list[j - 1].e }];
  }
  const out = [];
  const prev = list[i - 1];
  const next = list[i];
  const put = (marks, at) => { const sig = sigOf(marks); if (!out.some((x) => x.sig === sig)) out.push({ sig, s: at, e: at }); };
  const shared = prev && next ? prev.marks.filter((c) => next.marks.includes(c)).length : 0;
  if (prev) for (let k = prev.marks.length; k >= shared; k--) put(prev.marks.slice(0, k), k === prev.marks.length ? prev.e : prev.marks[k].ce);
  if (next) for (let k = next.marks.length; k >= shared; k--) put(next.marks.slice(0, k), k === next.marks.length ? next.s : next.marks[k].cs);
  if (!prev && !next) put([], list.at0 || 0);
  return out;
}

// ── the comparison ──

function compare(oldText, newText, opts) {
  const o = opts || {};
  const assets = o.assets || NO_ASSETS;
  const old = parseDocument(oldText, { side: 'old', assets });
  const now = parseDocument(newText, { side: 'new', assets });
  const cmp = new Comparison(old, now);
  cmp.run();
  return {
    changes: cmp.list(), tokens: cmp.tokens, frontMatter: cmp.frontMatter, newTokens: now.tokens, alias: cmp.alias,
    lines: now.lines,
  };
}

class Comparison {
  constructor(old, now) {
    this.old = old;
    this.now = now;
    this.changes = [];
    this.spots = []; // numbers that only followed: { line, from, to, text }
    this.numbers = new Map(); // `fig:2` → `3`
    this.slugs = new Map();
    this.alias = new Map(); // the id of a change → of the one it goes back with
    this.tokens = [];
    this.defs = new Map(); // the changes of `[name]: address` lines
    this.frontMatter = null;
    this.section = { old: '', now: '' };
    this.place = null;
  }

  run() {
    const rows = lineUp(this.old.nodes, this.now.nodes);
    for (const [a, b] of rows) this.follow(a, b);
    this.tokens = this.frame(rows, { old: this.old.frame, now: this.now.frame, root: true });
    this.definitions();
  }

  // What each number of the old version has become, by the headings and the
  // captions that were lined up.
  follow(a, b) {
    if (!a || !b) return;
    if (a.own && b.own && a.own.num && b.own.num) this.numbers.set(a.own.kind + ':' + a.own.num, b.own.num);
    if (a.slug && b.slug && a.slug !== b.slug) this.slugs.set(a.slug, b.slug);
  }

  add(change) {
    const c = Object.assign({ id: this.changes.length + 1, type: 'mod', place: this.placeNow(), old: null, now: null, edit: null }, change);
    this.changes.push(c);
    return c;
  }
  placeNow() { return this.place || this.section.now || this.section.old || '文件開頭'; }

  // ── one level of blocks: a document, what a list item or a quote holds ──
  //
  // `rows` are lined-up nodes; answers their tokens. Neighbours that came or
  // went together are one change (a section, a table's rows, the items of a list).
  frame(rows, where) {
    const out = [];
    for (let k = 0; k < rows.length; k++) {
      const [a, b] = rows[k];
      if (where.root) this.enter(a, b);
      if (a && b) { out.push(...this.gapBefore(b), ...this.pair(a, b, where)); continue; }
      const end = this.together(rows, k);
      const group = rows.slice(k, end);
      const change = this.add(this.wholeChange(group.map(([x, y]) => x || y), a ? 'del' : 'add'));
      change.edit = this.groupEdit(rows, k, end, where);
      for (let q = k; q < end; q++) {
        if (where.root && q > k) this.enter(rows[q][0], rows[q][1]);
        const node = rows[q][0] || rows[q][1];
        if (!a) out.push(...this.gapBefore(node));
        out.push(...this.whole(node, a ? 'del' : 'ins', change.id));
      }
      k = end - 1;
    }
    return out.concat(where.now.tail);
  }
  // What stands above a block and is not one: the blank rows, an anchor on a line of its own.
  gapBefore(b) { return b.lead || []; }
  enter(a, b) {
    if (a && a.kind === 'h') this.section.old = a.plain.trim();
    if (b && b.kind === 'h') this.section.now = b.plain.trim();
    else if (a && a.kind === 'h' && !b) this.section.now = a.plain.trim();
    const x = b || a;
    this.place = x.label || null;
  }
  // How many rows from `k` on make one change.
  together(rows, k) {
    const side = rows[k][0] ? 0 : 1;
    const at = (q) => (q < rows.length && rows[q][side] && !rows[q][1 - side] ? rows[q][side] : null);
    const first = at(k);
    let end = k + 1;
    if (first.kind === 'h') {
      while (at(end) && !(at(end).kind === 'h' && at(end).token.depth <= first.token.depth)) end++;
      return end;
    }
    // A figure and its caption, a table and its name.
    const capped = (x, y) => x && y && ((x.kind === 'fig' && y.caption === 'below') || (x.caption === 'above' && y.kind === 'table'));
    if (capped(first, at(end))) return end + 1;
    if (first.kind === 'item') while (at(end) && at(end).kind === 'item') end++;
    return end;
  }
  wholeChange(nodes, type) {
    const verb = type === 'add' ? '新增' : '刪除';
    const first = nodes[0];
    const fig = nodes.find((x) => x.kind === 'fig');
    const table = nodes.find((x) => x.kind === 'table');
    let text;
    if (first.kind === 'h') text = nodes.length > 1 ? verb + '一節「' + short(first.plain) + '」' : verb + '標題「' + short(first.plain) + '」';
    else if (fig) text = verb + (fig.figure === 'math' ? '公式' : fig.figure === 'image' ? '圖片' : '圖');
    else if (table) text = verb + '表格';
    else if (first.kind === 'item') text = nodes.length > 1 ? verb + ' ' + nodes.length + ' 項' : verb + '一項「' + short(first.plain) + '」';
    else if (first.kind === 'p' || first.kind === 'quote') text = verb + (first.caption ? '圖表說明' : first.kind === 'p' ? '一段' : first.callout ? '提示框' : '引用') + (first.plain.trim() ? '「' + short(first.plain) + '」' : '');
    else text = verb + ({ list: '清單', code: '程式碼', html: ' HTML 區塊', hr: '分隔線', fm: '文件資訊', fn: '註腳' }[first.kind] || '一段');
    const last = nodes[nodes.length - 1];
    const range = { line: first.root, end: last.root + (last.e - last.s), col: 0, endCol: 0 };
    return { type, text, [type === 'add' ? 'now' : 'old']: range };
  }

  // ── the edit that takes one change back ──

  // Rows k..end of a level came or went. Between two blocks that stand side by
  // side in the old version too, the old lines go back as they were, blank ones
  // and all; otherwise the block alone goes, or comes back below what stands
  // above it now.
  groupEdit(rows, k, end, where) {
    return this.ownEdit(rows, k, end, where) || (where.up ? Object.assign(where.up(), { wide: true }) : null);
  }
  // Null where the block opens the item or the quote it is in: its words cannot
  // leave the marker alone, so the item or the quote goes back as a whole.
  ownEdit(rows, k, end, { old, now }) {
    const side = rows[k][0] ? 0 : 1;
    const list = (s) => rows.map((r) => r[s]);
    const before = (s, q) => { for (let i = q - 1; i >= 0; i--) if (rows[i][s]) return rows[i][s]; return null; };
    const after = (s, q) => { for (let i = q; i < rows.length; i++) if (rows[i][s]) return rows[i][s]; return null; };
    const prevA = before(0, k);
    const prevB = before(1, k);
    const nextA = after(0, end);
    const nextB = after(1, end);
    const alone = (k === 0 || (rows[k - 1][0] && rows[k - 1][1])) && (end === rows.length || (rows[end][0] && rows[end][1]));
    const items = list(side)[k].kind === 'item';
    // In front of the first item: what starts the list has the number it starts with now.
    const led = () => (top === null ? now.lines.slice(nextB.s, nextB.e) : numberedAs(now.lines.slice(nextB.s, nextB.e), top));
    const top = items && !prevB && nextB && /^[ \t]*\d/.test(now.lines[nextB.s]) ? Number(/\d+/.exec(now.lines[side ? list(1)[k].s : nextB.s])[0]) : null;
    const shift = (lines) => {
      if (!items || side !== 0) return lines;
      const out = likeSibling(lines, list(0)[k], prevB || nextB);
      const one = list(0)[k].e - list(0)[k].s;
      return top === null ? out : numberedAs(out.slice(0, one), top).concat(out.slice(one));
    };
    if (top !== null && side === 1 && !(now.inner && list(1)[k].s === 0)) return this.edit(now, list(1)[k].s, nextB.e, led());
    const span = (f, prev, next) => [prev ? prev.e : f.from || 0, next ? next.s : f.lines.length];
    if (alone && !(side === 0 && prevB && prevB.open)) {
      const [ns, ne] = span(now, prevB, nextB);
      const [os, oe] = span(old, prevA, nextA);
      const own = side === 0 ? [list(0)[k].s, list(0)[end - 1].e] : [list(1)[k].s, list(1)[end - 1].e];
      const clean = (f, s, e, skip) => { for (let i = s; i < e; i++) if (f.lines[i].trim() && !(skip && i >= own[0] && i < own[1])) return false; return true; };
      if (clean(now, ns, ne, side === 1) && clean(old, os, oe, side === 0) && !(now.inner && ns === 0)) {
        return this.edit(now, ns, ne, shift(old.lines.slice(os, oe)));
      }
    }
    if (side === 1) {
      const s = list(1)[k].s;
      let e = list(1)[end - 1].e;
      // The block below takes its place behind the marker.
      if (now.inner && s === 0) return nextB ? this.edit(now, 0, nextB.e, led()) : null;
      if (!items) { if (nextB) while (e < nextB.s && !now.lines[e].trim()) e++; } else if (nextB) while (e < nextB.s && !now.lines[e].trim() && e - 1 >= s) e++;
      let from = s;
      if (!nextB) { const top = prevB ? prevB.e : 0; while (from > top && !now.lines[from - 1].trim()) from--; }
      return this.edit(now, from, e, []);
    }
    const own = shift(old.lines.slice(list(0)[k].s, list(0)[end - 1].e));
    if (prevB) {
      const at = prevB.e;
      const lead = prevA ? old.lines.slice(prevA.e, list(0)[k].s).filter((l) => !l.trim()) : [];
      if (!lead.length && !items) lead.push('');
      // A code block nothing closes would take in what comes below it.
      if (prevB.open) lead.unshift(prevB.fence.mark);
      const tail = !items && at < now.lines.length && now.lines[at].trim() ? [''] : [];
      return this.edit(now, at, at, lead.concat(own, tail));
    }
    if (now.inner && !nextB) return null;
    if (now.inner && nextB.s === 0) {
      const gap = nextA ? old.lines.slice(list(0)[end - 1].e, nextA.s).filter((l) => !l.trim()) : [];
      return this.edit(now, 0, 1, own.concat(items || gap.length || !nextA ? gap : [''], [now.lines[0]]));
    }
    const at = list(0)[k].kind === 'fm' ? 0 : nextB ? nextB.s : now.from || 0;
    return this.edit(now, at, at, own.concat(items || !nextB ? [] : ['']));
  }
  // Lines s..e of a level, as an edit of the document's own lines.
  edit(frame, s, e, lines) {
    return { start: frame.base + s, end: frame.base + e, lines: lines.map((l, i) => (frame.inner && s + i === 0 ? frame.firstPrefix + l : tidyLine(frame.prefix + l))) };
  }
  // A stretch of the text inside a level's lines, and nothing beside it.
  splice(frame, s, e, text, hang) {
    const root = frame.doc.lines;
    const first = frame.base + s.line;
    const last = frame.base + e.line;
    const rows = text.split('\n').map((l, i) => (i ? tidyLine(frame.prefix + (hang || '') + l) : l));
    rows[0] = root[first].slice(0, frame.cut(s.line, s.col)) + rows[0];
    rows[rows.length - 1] += root[last].slice(frame.cut(e.line, e.col));
    return { start: first, end: last + 1, lines: rows };
  }
  replaceNode(a, b, { old, now }) {
    let lines = old.lines.slice(a.s, a.e);
    if (a.kind === 'item') lines = likeSibling(lines, a, b);
    if (b.opens) lines = numberedAs(lines, Number(/\d+/.exec(b.first)[0]));
    return this.edit(now, b.s, b.e, lines);
  }

  // ── a pair ──

  pair(a, b, where) {
    if (a.key === b.key && a.raw === b.raw) return [b.token];
    if (a.key === b.key && a.kind !== 'list' && a.kind !== 'quote' && a.kind !== 'table' && !a.inline) return [b.token];
    if (a.kind !== b.kind) {
      // `![x][i]` with its definition on one side only: a picture there, words here.
      const change = this.definition(a.ref || b.ref);
      if (!change) return this.exchange(a, b, where, {});
      return [{ type: 'cmpFigure', raw: '', id: change.id, old: [a.token], now: [b.token] }];
    }
    const how = this['pair_' + b.kind];
    return how ? how.call(this, a, b, where) : this.exchange(a, b, where, {});
  }
  // Shown as the old one and then the new one, one change.
  exchange(a, b, where, what) {
    const change = this.add(Object.assign({
      type: 'mod', text: '有修改', old: rangeOf(a), now: rangeOf(b), edit: this.replaceNode(a, b, where),
    }, what));
    return [...this.whole(a, 'del', change.id), ...this.whole(b, 'ins', change.id)];
  }
  pair_hr(a, b) { return [b.token]; }

  pair_p(a, b, where) {
    const t = this.inline(a, b, where);
    return [Object.assign({}, b.token, { tokens: t.tokens, cmp: t.ids.length ? { cls: 'mod', ids: t.ids } : undefined })];
  }
  pair_h(a, b, where) {
    if (a.token.depth !== b.token.depth) return this.exchange(a, b, where, { text: '標題 ' + a.token.depth + ' 改為標題 ' + b.token.depth });
    const t = this.inline(a, b, where);
    return [Object.assign({}, b.token, { tokens: t.tokens, mdHeading: b.plain, cmp: t.ids.length ? { cls: 'mod', ids: t.ids } : undefined })];
  }
  pair_fn(a, b, where) {
    this.place = '註腳 ' + b.token.label;
    if (a.token.label !== b.token.label || !a.inline || !b.inline) {
      const change = this.add({ text: '註腳有修改', old: rangeOf(a), now: rangeOf(b), edit: this.replaceNode(a, b, where) });
      const tokens = [...wrapAll(a.token.tokens, 'del', change.id, true), ...wrapAll(b.token.tokens, 'ins', change.id)];
      return [Object.assign({}, b.token, { tokens })];
    }
    const t = this.inline(a, b, where);
    return [Object.assign({}, b.token, { tokens: t.tokens })];
  }

  pair_quote(a, b, where) {
    if (a.callout !== b.callout) return this.exchange(a, b, where, { text: a.callout && b.callout ? '提示框的類型有修改' : b.callout ? '引用改為提示框' : '提示框改為引用' });
    const rows = lineUp(a.children, b.children);
    const tokens = this.frame(rows, { old: a.frame, now: b.frame, up: () => this.replaceNode(a, b, where) });
    return [Object.assign({}, b.token, { tokens })];
  }

  pair_list(a, b, where) {
    if (a.token.ordered !== b.token.ordered) {
      return this.exchange(a, b, where, { text: a.token.ordered ? '編號列表改為項目符號' : '項目符號改為編號列表' });
    }
    // The number a list starts with is its own; the ones after it only follow.
    const first = b.children[0];
    if (b.token.ordered) first.opens = true;
    const from = (x) => Number(x.token.start) || 0;
    let start = null;
    if (b.token.ordered && from(a) !== from(b)) {
      start = this.add({ text: '編號從 ' + from(a) + ' 開始 → 從 ' + from(b) + ' 開始', old: rangeOf(a), now: { line: first.root, end: first.root + 1, col: 0, endCol: 0 },
        edit: this.edit(b.frame, first.s, first.e, numberedAs(b.frame.lines.slice(first.s, first.e), from(a))) });
    }
    // Two items change places only as one going and one coming.
    const rows = lineUp(a.children, b.children);
    const here = { old: a.frame, now: b.frame, up: where.up };
    const items = [];
    let n = Number(b.token.start) || 1;
    const m = { n: Number(a.token.start) || 1 };
    for (const t of this.items(rows, here)) {
      if (b.token.ordered) { t.cmpValue = t.cmpOld ? m.n : n; }
      if (!t.cmpNew) m.n++;
      if (!t.cmpOld) n++;
      items.push(t);
    }
    if (start) items.find((t) => !t.cmpOld).cmpStart = start.id;
    return [Object.assign({}, b.token, { items, loose: b.token.loose })];
  }
  items(rows, where) {
    const out = [];
    for (let k = 0; k < rows.length; k++) {
      const [a, b] = rows[k];
      if (a && b) { out.push(...this.item(a, b, where)); continue; }
      const end = this.together(rows, k);
      const change = this.add(this.wholeChange(rows.slice(k, end).map(([x, y]) => x || y), a ? 'del' : 'add'));
      change.edit = this.groupEdit(rows, k, end, where);
      for (let q = k; q < end; q++) out.push(this.wholeItem(rows[q][0] || rows[q][1], a ? 'del' : 'ins', change.id));
      k = end - 1;
    }
    return out;
  }
  wholeItem(node, cls, id) {
    const t = this.whole(node, cls, id)[0];
    t[cls === 'del' ? 'cmpOld' : 'cmpNew'] = true;
    return t;
  }
  item(a, b, where) {
    if (a.raw === b.raw && a.key === b.key) return [Object.assign({}, b.token)];
    const first = [a.children[0], b.children[0]];
    // The words behind the marker stay behind it: a first block of another kind is another item.
    const other = a.token.task !== b.token.task || a.token.checked !== b.token.checked;
    if (other || !first[0] !== !first[1] || (first[0] && first[0].kind !== first[1].kind && first[0].raw !== first[1].raw)) {
      const text = !other ? '「' + short(b.plain) + '」有修改'
        : a.token.task && b.token.task ? (b.token.checked ? '勾選' : '取消勾選') + '「' + short(b.children[0] ? b.children[0].plain : '') + '」'
          : b.token.task ? '改為待辦項目' : '待辦項目改為一般項目';
      const change = this.add({ text, old: rangeOf(a), now: rangeOf(b), edit: this.replaceNode(a, b, where) });
      return [this.wholeItem(a, 'del', change.id), this.wholeItem(b, 'ins', change.id)];
    }
    const rows = first[0] ? [first].concat(lineUp(a.children.slice(1), b.children.slice(1))) : [];
    const tokens = this.frame(rows, { old: a.frame, now: b.frame, up: () => this.replaceNode(a, b, where) });
    return [Object.assign({}, b.token, { tokens: itemTokens(tokens, b.token.loose) })];
  }

  pair_code(a, b, where) {
    const lang = (x) => String(x.token.lang || '').trim();
    const ids = [];
    if (lang(a) !== lang(b)) {
      const change = this.add({
        text: '語言 ' + (lang(a) || '純文字') + ' → ' + (lang(b) || '純文字'), old: rangeOf(a), now: rangeOf(b),
        edit: a.fence && b.fence ? this.edit(where.now, b.s, b.s + 1, [b.fence.indent + b.fence.mark + String(a.token.lang || '')]) : this.replaceNode(a, b, where),
      });
      ids.push(change.id);
    }
    const A = a.code.map((l) => ({ key: l, soft: l, plain: l, kind: 'p' }));
    const B = b.code.map((l) => ({ key: l, soft: l, plain: l, kind: 'p' }));
    A.forEach((x, i) => { x.i = i; });
    B.forEach((x, i) => { x.i = i; });
    const rows = lineUp(A, B).map(([x, y]) => (x && y && x.key !== y.key ? [x, y, true] : [x, y]));
    const shown = []; // { o, n, id }
    // A line of the old code that would end the block as it stands now.
    const ends = b.fence && a.code.some((l) => new RegExp('^ {0,3}' + (b.fence.mark[0] === '~' ? '~' : '`') + '{' + b.fence.mark.length + ',}[ \\t]*$').test(l));
    // The code as it stood behind its fence, now behind this one.
    const back = (from, n) => (!a.fence || !b.fence || a.fence.indent === b.fence.indent ? where.old.lines.slice(a.codeAt + from, a.codeAt + from + n)
      : a.code.slice(from, from + n).map((l) => (l ? b.fence.indent + l : l)));
    const loose = !a.fence !== !b.fence || ends;
    const same = ([x, y, d]) => x && y && !d;
    for (let k = 0; k < rows.length; k++) {
      if (same(rows[k])) { shown.push({ o: rows[k][0].i, n: rows[k][1].i }); continue; }
      let end = k;
      while (end < rows.length && !same(rows[end])) end++;
      const olds = rows.slice(k, end).filter((r) => r[0]).map((r) => r[0].i);
      const news = rows.slice(k, end).filter((r) => r[1]).map((r) => r[1].i);
      const at = news.length ? news[0] : k ? rows[k - 1][1].i + 1 : 0;
      const top = b.codeAt;
      const from = olds.length ? olds[0] : 0;
      const n = Math.max(olds.length, news.length);
      const change = this.add({
        type: !olds.length ? 'add' : !news.length ? 'del' : 'mod',
        text: !olds.length ? '新增 ' + n + ' 行程式碼' : !news.length ? '刪除 ' + n + ' 行程式碼' : n === 1 ? codeText(a.code[olds[0]], b.code[news[0]]) : '修改 ' + n + ' 行程式碼',
        old: olds.length ? { line: a.root + a.codeAt - a.s + from, end: a.root + a.codeAt - a.s + from + olds.length, col: 0, endCol: 0 } : null,
        now: news.length ? { line: b.root + top - b.s + at, end: b.root + top - b.s + at + news.length, col: 0, endCol: 0 } : null,
        edit: loose ? Object.assign(this.replaceNode(a, b, where), { wide: true })
          : this.edit(where.now, top + at, top + at + news.length, back(from, olds.length)),
      });
      ids.push(change.id);
      for (const [x, y] of rows.slice(k, end)) {
        if (x && y) {
          const words = wordRuns(codeAtoms(x.key), codeAtoms(y.key));
          shown.push({ o: x.i, n: y.i, id: change.id, words });
        } else shown.push({ o: x ? x.i : null, n: y ? y.i : null, id: change.id });
      }
      k = end - 1;
    }
    return [{ type: 'cmpCode', raw: '', old: a, now: b, rows: shown, cmp: ids.length ? { cls: 'mod', ids } : undefined }];
  }

  pair_fig(a, b, where) {
    const what = { wavedrom: '波形有修改', math: '公式有修改', image: '圖片有更換' };
    const text = a.figure !== b.figure ? '圖改用另一種畫法' : what[b.figure] || '圖有修改';
    const sameFile = a.raw.trim() === b.raw.trim();
    const def = sameFile && a.ref ? this.definition(a.ref) : null;
    if (a.picture && b.picture && a.picture === b.picture) {
      // Only the number of the caption in its title followed.
      if (a.own && b.own && a.own.num !== b.own.num && a.title.replace(a.own.num, () => b.own.num) === b.title) {
        this.spots.push({ line: b.own.line, col: b.own.col, now: b.own.num, old: a.own.num });
        return [{ type: 'cmpCaption', raw: '', token: b.token, now: b.title, num: b.own.num, was: a.own.num }];
      }
      // The picture is the same, its caption is not.
      const change = def || this.add({ text: '圖說 ' + arrow(a.title, b.title), old: rangeOf(a), now: rangeOf(b), edit: this.replaceNode(a, b, where) });
      return [{ type: 'cmpCaption', raw: '', token: b.token, old: a.title, now: b.title, id: change.id }];
    }
    const change = def || this.add({ text: sameFile ? '圖檔內容有更新' : text, old: rangeOf(a), now: rangeOf(b), file: sameFile || undefined, edit: sameFile ? null : this.replaceNode(a, b, where) });
    return [{ type: 'cmpFigure', raw: '', id: change.id, old: [a.token], now: [b.token] }];
  }

  pair_html(a, b, where) {
    if (a.raw.trim() === b.raw.trim()) {
      const change = this.add({ text: '圖檔內容有更新', old: rangeOf(a), now: rangeOf(b), file: true, edit: null });
      // Half of a construct (a cell of a table written over several blocks) cannot be shown twice.
      return closesItself(b.raw) ? [{ type: 'cmpFigure', raw: '', id: change.id, old: [a.token], now: [b.token] }] : [b.token];
    }
    return this.exchange(a, b, where, { text: 'HTML 區塊有修改' });
  }

  pair_fm(a, b, where) {
    this.place = '文件資訊';
    const rows = [];
    const entry = (x, cls, id) => ({ label: x.label, nested: x.nested, value: x.value, cls, id });
    const lined = commonPairs(a.fields.map((x) => x.key), b.fields.map((x) => x.key)).concat([[a.fields.length, b.fields.length]]);
    let i = 0;
    let j = 0;
    const line = (f) => f.s;
    for (const [x, y] of lined) {
      const gone = a.fields.slice(i, x);
      const come = b.fields.slice(j, y);
      const at = j ? b.fields[j - 1].e : 1;
      for (const f of gone) {
        const change = this.add({ type: 'del', text: '刪除「' + f.label + '」', old: { line: f.s, end: f.e, col: 0, endCol: 0 }, edit: this.edit(where.now, at, at, where.old.lines.slice(f.s, f.e)) });
        rows.push(entry(f, 'del', change.id));
      }
      for (const f of come) {
        const change = this.add({ type: 'add', text: '新增「' + f.label + '」', now: { line: f.s, end: f.e, col: 0, endCol: 0 }, edit: this.edit(where.now, line(f), f.e, []) });
        rows.push(entry(f, 'ins', change.id));
      }
      i = x + 1;
      j = y + 1;
      if (x >= a.fields.length) break;
      const f = a.fields[x];
      const g = b.fields[y];
      if (f.value === g.value) { if (!g.title) rows.push(entry(g)); continue; }
      const change = this.add({
        text: g.label + '：' + arrow(f.value.replace(/\s+/g, ' '), g.value.replace(/\s+/g, ' ')), old: { line: f.s, end: f.e, col: 0, endCol: 0 }, now: { line: g.s, end: g.e, col: 0, endCol: 0 },
        edit: this.edit(where.now, g.s, g.e, where.old.lines.slice(f.s, f.e)),
      });
      rows.push(Object.assign(entry(g, 'mod', change.id), { was: f.value }));
    }
    this.frontMatter = rows;
    return [b.token];
  }

  // ── tables ──

  pair_table(a, b, where) {
    const label = b.label || (this.place || this.section.now || '文件開頭') + '，表格';
    this.place = label;
    const cols = this.columns(a, b);
    const ids = [];
    const mark = (c) => { ids.push(c.id); return c; };
    const colChange = new Map();
    const newLines = where.now.lines.slice(b.s, b.e);
    cols.forEach((c, k) => {
      if (c.a !== null && c.b !== null) {
        const al = (x) => x || '';
        if (al(a.token.align[c.a]) !== al(b.token.align[c.b])) {
          const names = { '': '預設', left: '靠左', center: '置中', right: '靠右' };
          const cells = b.delim.slice();
          cells[c.b] = ' ' + ({ left: ':---', center: ':---:', right: '---:' }[al(a.token.align[c.a])] || '---') + ' ';
          mark(this.add({ text: '「' + short(b.rows[0].cells[c.b].plain) + '」欄對齊 ' + names[al(a.token.align[c.a])] + ' → ' + names[al(b.token.align[c.b])],
            old: rangeOf(a), now: rangeOf(b), edit: this.edit(where.now, b.s + 1, b.s + 2, [pipes(cells)]) }));
        }
        return;
      }
      const added = c.a === null;
      const name = (added ? b.rows[0].cells[c.b] : a.rows[0].cells[c.a]).plain;
      const change = mark(this.add({ type: added ? 'add' : 'del', text: (added ? '新增' : '刪除') + '「' + (short(name) || '未命名') + '」欄', [added ? 'now' : 'old']: rangeOf(added ? b : a) }));
      colChange.set(k, change);
    });
    const rows = lineUp(a.rows.slice(1).map((r) => Object.assign({}, r, { key: r.keyOf(cols.filter((c) => c.a !== null && c.b !== null).map((c) => c.a)), soft: r.softOf(cols.filter((c) => c.a !== null && c.b !== null).map((c) => c.a)) })),
      b.rows.slice(1).map((r) => Object.assign({}, r, { key: r.keyOf(cols.filter((c) => c.a !== null && c.b !== null).map((c) => c.b)), soft: r.softOf(cols.filter((c) => c.a !== null && c.b !== null).map((c) => c.b)) })));
    const all = [[a.rows[0], b.rows[0]]].concat(rows);
    // A column back (or away): every line of the table, one cell each.
    for (const [k, change] of colChange) {
      const c = cols[k];
      const lines = newLines.slice();
      const at = (() => { for (let q = k - 1; q >= 0; q--) if (cols[q].b !== null) return cols[q].b + 1; return 0; })();
      const fix = (row, line, cell) => {
        const cells = row.slice();
        if (c.a === null) cells.splice(c.b, 1); else { while (cells.length < at) cells.push('  '); cells.splice(at, 0, cell || '  '); }
        lines[line] = pipes(cells);
      };
      fix(b.delim, 1, c.a === null ? '' : a.delim[c.a]);
      for (const [x, y] of all) if (y) fix(y.source, y.at, x && c.a !== null ? x.source[c.a] : '');
      change.edit = c.a === null && b.token.header.length === 1 ? null : this.edit(where.now, b.s, b.e, lines);
    }
    const sameCols = cols.every((c, k) => c.a === k && c.b === k);
    const drawn = [];
    const width = cols.length;
    const cellsOf = (row, side, make) => Array.from({ length: width }, (x, k) => {
      const i = cols[k][side];
      const t = i === null || !row.cells[i] ? NO_CELL : row.cells[i].token;
      return make(t, k);
    });
    const align = cols.map((c) => (c.b !== null ? b.token.align[c.b] : a.token.align[c.a]) || null);
    for (let k = 0; k < all.length; k++) {
      const [x, y] = all[k];
      if (x && y) {
        this.place = k === 0 ? label + '，欄名' : label + (y.cells[0] && y.cells[0].plain.trim() ? '，' + short(y.cells[0].plain) : '，第 ' + y.at2 + ' 列');
        const rowIds = [];
        const cells = Array.from({ length: width }, (z, q) => {
          const c = cols[q];
          if (c.b === null || c.a === null) {
            const change = colChange.get(q);
            const cell = ((c.b === null ? x.cells[c.a] : y.cells[c.b]) || {}).token || NO_CELL;
            return { text: cell.text, tokens: wrapAll(cell.tokens, c.b === null ? 'del' : 'ins', change.id, c.b === null), align: align[q], cmpCell: { cls: c.b === null ? 'del' : 'ins', ids: [change.id] } };
          }
          const p = x.cells[c.a];
          const n = y.cells[c.b];
          if (p.key === n.key && p.text === n.text) return { text: n.token.text, tokens: n.tokens, align: align[q] };
          const t = this.cell(p, n, y, c.b, b, where);
          rowIds.push(...t.ids);
          return { text: n.token.text, tokens: t.tokens, align: align[q], cmpCell: t.ids.length ? { cls: 'mod', ids: t.ids } : undefined };
        });
        drawn.push({ cells, cmp: rowIds.length ? { cls: 'mod', ids: rowIds } : undefined });
        continue;
      }
      let end = k + 1;
      const side = x ? 0 : 1;
      while (end < all.length && all[end][side] && !all[end][1 - side]) end++;
      const list = all.slice(k, end).map((r) => r[side]);
      const name = (r) => (r.cells[0] && short(r.cells[0].plain)) || '';
      this.place = label;
      const prev = (() => { for (let q = k - 1; q >= 0; q--) if (all[q][1]) return all[q][1]; return null; })();
      const at = b.s + (prev && prev.at ? prev.at + 1 : 2);
      const change = mark(this.add({
        type: side ? 'add' : 'del',
        text: (side ? '新增' : '刪除') + (list.length > 1 ? ' ' + list.length + ' 列：' + list.map(name).filter(Boolean).slice(0, 3).join('、') + (list.length > 3 ? '…' : '') : '一列 ' + name(list[0])).replace(/[：\s]+$/, ''),
        [side ? 'now' : 'old']: { line: (side ? b : a).root + list[0].at, end: (side ? b : a).root + list[list.length - 1].at + 1, col: 0, endCol: 0 },
        edit: side ? this.edit(where.now, b.s + list[0].at, b.s + list[list.length - 1].at + 1, [])
          : this.edit(where.now, at, at, list.map((r) => (sameCols ? where.old.lines[a.s + r.at]
            : pipes(Array.from({ length: b.token.header.length }, (z, q) => { const c = cols.find((w) => w.b === q); return c.a === null ? '  ' : r.source[c.a] || '  '; }))))),
      }));
      for (const r of list) {
        drawn.push({ cells: cellsOf(r, side ? 'b' : 'a', (t, q) => ({ text: t.text, tokens: wrapAll(t.tokens, side ? 'ins' : 'del', change.id, !side), align: align[q] })), cmp: { cls: side ? 'ins' : 'del', ids: [change.id] } });
      }
      k = end - 1;
    }
    this.place = null;
    const header = drawn[0].cells.map((c) => Object.assign({ header: true }, c));
    return [{ type: 'table', raw: b.token.raw, align, header, rows: drawn.slice(1).map((r) => r.cells), cmpRows: drawn.map((r) => r.cmp) }];
  }
  // The columns of both, in order: [{ a, b }], either null. By name first, then
  // by what stands in them; as many columns as before, in the same places, is
  // one renamed.
  columns(a, b) {
    const names = (t) => t.rows[0].cells.map((c) => c.soft);
    const A = names(a);
    const B = names(b);
    const pairs = commonPairs(A, B);
    const out = [];
    let i = 0;
    let j = 0;
    const body = (t, k) => ({ plain: t.rows.slice(1).map((r) => (r.cells[k] ? r.cells[k].plain : '')).join(' ') });
    for (const [x, y] of pairs.concat([[A.length, B.length]])) {
      const as = [];
      const bs = [];
      while (i < x) as.push(i++);
      while (j < y) bs.push(j++);
      if (as.length === bs.length) as.forEach((p, k) => out.push({ a: p, b: bs[k] }));
      else {
        let from = 0;
        for (const p of as) {
          let hit = -1;
          for (let k = from; k < bs.length; k++) if (alike(body(a, p), body(b, bs[k])) > 0.6) { hit = k; break; }
          if (hit < 0) { out.push({ a: p, b: null }); continue; }
          for (; from < hit; from++) out.push({ a: null, b: bs[from] });
          out.push({ a: p, b: bs[from++] });
        }
        for (; from < bs.length; from++) out.push({ a: null, b: bs[from] });
      }
      if (x < A.length) { out.push({ a: x, b: y }); i = x + 1; j = y + 1; }
    }
    return out;
  }
  cell(p, n, row, col, table, where) {
    const line = table.s + row.at;
    const src = where.now.lines[line];
    return this.words(p, n, (from, to, text) => {
      if (n.at === null) {
        const cells = row.source.slice();
        while (cells.length <= col) cells.push('  ');
        cells[col] = ' ' + text + ' ';
        return this.edit(where.now, line, line + 1, [pipes(cells)]);
      }
      let put = text;
      if (n.text === '' && text) put = (src[n.at - 1] === '|' ? ' ' : '') + text + (src[n.at] === '|' ? ' ' : '');
      return this.splice(where.now, { line, col: n.at + from }, { line, col: n.at + to }, put);
    }, (at) => ({ line: table.root + row.at, col: where.now.cut(line, n.at + at) }), (at) => ({ line: 0, col: at }));
  }

  // ── words of a text ──

  inline(a, b, where) {
    const now = where.now;
    const old = where.old;
    return this.words(a.inline, b.inline, (from, to, text) => this.splice(now, b.inline.place(from), b.inline.place(to), text, b.inline.hang), (at) => { const p = b.inline.place(at); return { line: now.base + p.line, col: now.cut(p.line, p.col) }; },
    (at) => { const p = a.inline.place(at); return { line: old.base + p.line, col: old.cut(p.line, p.col) }; });
  }
  // `put(from, to, text)` is the edit that writes `text` over that stretch of the
  // new source; `nowAt` / `oldAt` say where an offset stands in the documents.
  words(was, is, put, nowAt, oldAt) {
    // A number only one side has is one of its words.
    const both = !was.own === !is.own;
    const p = both ? was : was.numbered();
    const n = both ? is : is.numbered();
    const A = this.followed(p.atoms);
    const B = n.atoms;
    const found = wordRuns(A, B);
    let runs = balance(A, B, found);
    const whole = () => [{ o: [0, A.length], n: [0, B.length], os: p.from, oe: p.to, ns: n.from, ne: n.to }];
    if (!runs) runs = whole();
    // Each put back must read as the old words in the new text: if one does not, the text is one change.
    // In a very long text with very many, every second one at once: reading it all for each takes minutes.
    const reads = (some) => {
      let text = '';
      const want = [];
      let at = 0;
      let k = 0;
      for (const r of some) {
        text += n.text.slice(at, r.ns) + p.text.slice(r.os, r.oe);
        for (; k < r.n[0]; k++) want.push(B[k].sig0);
        for (let q = r.o[0]; q < r.o[1]; q++) want.push(A[q].sig0);
        at = r.ne;
        k = r.n[1];
      }
      for (; k < B.length; k++) want.push(B[k].sig0);
      return want.join('\u0002') === n.read(text + n.text.slice(at)).atoms.map((x) => x.sig0).join('\u0002');
    };
    const tries = runs.length * n.text.length <= MANY_READS ? runs.map((r) => [r]) : [0, 1].map((odd) => runs.filter((r, q) => q % 2 === odd));
    if (!tries.every(reads)) runs = whole();
    // The same words in the source: a picture whose file is another one, or
    // what a definition elsewhere made of them (that has its own line in the list).
    runs = runs.filter((r) => {
      if (p.text.slice(r.os, r.oe) !== n.text.slice(r.ns, r.ne)) return true;
      r.def = A.slice(r.o[0], r.o[1]).concat(B.slice(r.n[0], r.n[1])).reduce((c, x) => c || (x.ref ? this.definition(x.ref) : null), null);
      r.file = B.slice(r.n[0], r.n[1]).some((x) => x.image);
      return r.def || r.file;
    });
    const ids = [];
    for (const r of runs) {
      if (r.def) { r.id = r.def.id; ids.push(r.id); continue; }
      const gone = plainOf(A, r.o);
      const come = plainOf(B, r.n);
      const change = this.add({
        type: 'mod', text: r.file ? '圖檔內容有更新' : wordText(A, r.o, B, r.n, gone, come),
        old: span(oldAt(r.os), oldAt(r.oe)), now: span(nowAt(r.ns), nowAt(r.ne)),
        file: r.file || undefined, edit: r.file ? null : put(r.ns, r.ne, p.text.slice(r.os, r.oe)),
      });
      r.id = change.id;
      ids.push(change.id);
    }
    // The numbers that only followed.
    const quiet = new Map();
    for (const [x, y] of found.pairs) {
      if (runs.some((r) => y >= r.n[0] && y < r.n[1])) continue;
      // A link to a heading that has another number now has another id too.
      B[y].marks.forEach((c, k) => {
        const from = A[x].marks[k] && A[x].marks[k].was;
        if (!from || from === c.href || c.noted) return;
        c.noted = true;
        const i = n.text.lastIndexOf('(' + c.href, c.ce);
        if (i >= c.cs) { const at = nowAt(i + 1); this.spots.push({ line: at.line, col: at.col, now: c.href, old: from, link: true }); }
      });
      if (A[x].text === B[y].text || !B[y].num) continue;
      const at = nowAt(B[y].s);
      this.spots.push({ line: at.line, col: at.col, now: B[y].text, old: A[x].text });
      quiet.set(y, A[x].text);
    }
    if (p.own !== n.own && (p.own || n.own) && !(runs.length && runs[0].ns < n.ownTo)) {
      const at = nowAt(n.ownAt);
      this.spots.push({ line: at.line, col: at.col, now: n.own, old: p.own });
      if (n.own) quiet.set(-1, p.own);
    }
    return { ids, tokens: mergeInline(p, A, n, runs, quiet) };
  }
  // The old atoms with their numbers, and the ids of their links, as the new version has them.
  followed(atoms) {
    const marks = new Map();
    const mark = (c) => {
      if (!marks.has(c)) {
        const to = c.href && c.href[0] === '#' ? this.slugs.get(decode(c.href.slice(1))) : undefined;
        marks.set(c, to === undefined ? c : Object.assign({}, c, { was: c.href, sig: c.sig.replace(c.href, () => '#' + to) }));
      }
      return marks.get(c);
    };
    return atoms.map((x) => {
      const to = x.num && this.numbers.get(x.num.mask);
      const list = x.marks.map(mark);
      if (!to && list.every((c, i) => c === x.marks[i])) return x;
      const own = x.key.slice(x.key.indexOf('\u0002') + 1);
      return Object.assign({}, x, { marks: list, key: sigOf(list) + '\u0002' + (to ? x.num.kind + ':' + to : own) });
    });
  }

  // `[name]: address` lines: what links and pictures by that name lead to. The
  // change of one of them, made once: a picture that shows it has the same.
  definition(tag) {
    if (!this.defs.has(tag)) this.defs.set(tag, this.defChange(tag, this.old.defs.get(tag), this.now.defs.get(tag)));
    return this.defs.get(tag);
  }
  defChange(tag, was, d) {
    if (!was && !d) return null;
    const pictured = this.old.pictured.has(tag) || this.now.pictured.has(tag);
    const linked = this.old.linked.has(tag) || this.now.linked.has(tag);
    const what = linked ? '連結' : '圖片';
    const place = what + ' [' + (d || was).label + ']';
    const at = (x) => ({ line: x.line, end: x.end, col: 0, endCol: 0 });
    if (was && d) {
      const title = (x) => x.title || '';
      if (was.href === d.href && title(was) === title(d)) return null;
      if (d.href[0] === '#' && this.slugs.get(was.href.slice(1)) === d.href.slice(1)) return null;
      // Another file with the same picture in it.
      if (!linked && title(was) === title(d) && this.old.assets.keyOf('old', was.href) === this.now.assets.keyOf('new', d.href)) return null;
      const change = this.add({ place, text: was.href !== d.href ? arrow(was.href, d.href) : pictured ? '圖說 ' + arrow(was.title, d.title) : '提示文字 ' + arrow(was.title, d.title), old: at(was), now: at(d),
        inDef: true, edit: this.edit(d.frame, d.s, d.e, was.frame.lines.slice(was.s, was.e)) });
      if (linked) { change.link = tag; change.href = d.href; }
      return change;
    }
    if (d) return this.add({ type: 'add', place, text: '新增' + what + '位址 ' + short(d.href), now: at(d), inDef: true,
      // The marker of the quote or the item it opens stays.
      edit: this.edit(d.frame, d.s, d.e, d.frame.inner && d.s === 0 ? [''] : []) });
    // Away while something still needs it: the address goes back to the end of the text.
    let end = this.now.lines.length;
    while (end > 0 && !this.now.lines[end - 1].trim()) end--;
    return this.add({ type: 'del', place, text: '刪除' + what + '位址 ' + short(was.href), old: at(was), inDef: true, edit: { start: end, end, lines: ([...this.now.defs.values()].some((x) => x.end === end && !x.frame.inner) ? [] : ['']).concat(was.frame.lines.slice(was.s, was.e)) } });
  }
  definitions() {
    const needs = (doc, tag) => doc.linked.has(tag) || doc.pictured.has(tag);
    for (const [tag, d] of this.now.defs) {
      // Also one only the old version needs: what it stands in may come back.
      if (this.old.defs.has(tag) ? needs(this.now, tag) || needs(this.old, tag) : needs(this.now, tag) && this.old.text.toLowerCase().includes('[' + d.label.toLowerCase() + ']')) this.definition(tag);
    }
    for (const tag of this.old.defs.keys()) if (!this.now.defs.has(tag) && needs(this.old, tag)) this.definition(tag);
  }

  // ── a whole block, all of it new or gone ──

  whole(node, cls, id) {
    const t = Object.assign({}, node.token, { cmp: { cls, ids: [id] } });
    const old = cls === 'del';
    const kids = (list) => list.reduce((out, k) => out.concat(this.whole(k, cls, id)), []);
    switch (node.kind) {
      case 'h': return [Object.assign(t, { tokens: wrapAll(node.token.tokens, cls, id, old), mdHeading: (old ? '舊版 ' : '') + node.plain })];
      case 'p': case 'fn': return [Object.assign(t, { tokens: wrapAll(node.token.tokens, cls, id, old) })];
      case 'item': return [Object.assign(t, { tokens: itemTokens(kids(node.children), node.token.loose) })];
      case 'list': {
        let n = Number(node.token.start) || 1;
        return [Object.assign(t, { items: node.children.map((k) => { const i = this.whole(k, cls, id)[0]; if (node.token.ordered) i.cmpValue = n++; return i; }) })];
      }
      case 'quote': return [Object.assign(t, { tokens: kids(node.children) })];
      case 'table': {
        const cells = (r) => r.cells.map((c, i) => ({ text: c.text, tokens: wrapAll(c.tokens, cls, id, old), align: node.token.align[i] || null }));
        return [Object.assign(t, { header: cells(node.rows[0]), rows: node.rows.slice(1).map(cells), cmpRows: node.rows.map(() => ({ cls, ids: [id] })) })];
      }
      case 'code': return [{ type: 'cmpCode', raw: '', old: node, now: node, rows: node.code.map((l, i) => (old ? { o: i, n: null, id } : { o: null, n: i, id })), cmp: { cls, ids: [id] } }];
      case 'fig': return [{ type: 'cmpBlock', raw: '', cls, id, tokens: [node.token], old }];
      case 'html': return [{ type: 'cmpBlock', raw: '', cls, id, tokens: [node.token], old, html: true }];
      case 'hr': return [{ type: 'cmpBlock', raw: '', cls, id, tokens: [node.token], old }];
      case 'fm': {
        this.frontMatter = (this.frontMatter || []).concat(node.fields.map((f) => ({ label: f.label, nested: f.nested, value: f.value, cls, id })));
        return [node.token];
      }
      default: return [t];
    }
  }

  // ── the list ──

  // A change that can only go back with the whole of what it is in takes the other
  // changes in there along: they are one line of the list, which names them all.
  absorb(list) {
    const gone = new Set();
    // An address written in a quote or an item that came or went goes with it.
    const over = (w, c) => ['old', 'now'].every((k) => !c[k] || (w[k] && w[k].line <= c[k].line && w[k].end >= c[k].end));
    for (const c of list) {
      const w = c.inDef && list.find((x) => !x.inDef && x.edit && over(x, c));
      if (w) { gone.add(c); this.alias.set(c.id, w.id); }
    }
    for (const w of list) {
      if (gone.has(w) || !w.edit || !w.edit.wide) continue;
      const inside = (e) => (e.start === e.end ? e.start > w.edit.start && e.start < w.edit.end : e.start >= w.edit.start && e.end <= w.edit.end);
      const with_ = list.filter((c) => c !== w && !gone.has(c) && c.edit && inside(c.edit));
      if (!with_.length) continue;
      for (const c of with_) { gone.add(c); this.alias.set(c.id, w.id); }
      w.text += '（連同：' + with_.map((c) => c.text).join('、') + '）';
      w.type = 'mod';
    }
    return list.filter((c) => !gone.has(c));
  }
  list() {
    const out = this.absorb(this.changes.filter((c) => c.text));
    if (this.spots.length) {
      const byLine = new Map();
      for (const s of this.spots) { if (!byLine.has(s.line)) byLine.set(s.line, []); byLine.get(s.line).push(s); }
      const lines = [...byLine.keys()].sort((a, b) => a - b);
      const from = lines[0];
      const to = lines[lines.length - 1] + 1;
      const text = this.now.lines.slice(from, to);
      for (const [line, spots] of byLine) {
        let row = text[line - from];
        for (const s of spots.sort((a, b) => b.col - a.col)) row = row.slice(0, s.col) + s.old + row.slice(s.col + s.now.length);
        text[line - from] = row;
      }
      // While anything else differs the numbers are as they should be; putting them back alone would make them wrong.
      const count = this.spots.filter((s) => !s.link).length;
      if (count) out.push({ id: this.changes.length + 1, type: 'num', place: '編號', text: '編號跟著調整 ' + count + ' 處',
        old: null, now: { line: from, end: to, col: 0, endCol: 0 }, spots: count,
        edit: out.length ? null : { start: from, end: to, lines: text } });
    }
    return out;
  }
}

// ── tokens ──

const NO_CELL = { text: '', tokens: [] };
const VOID = /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/i;
// Whether a piece of HTML closes what it opens: only then can it stand in an element of lib/compare-page.js's.
function closesItself(html) {
  const open = [];
  for (const m of html.replace(/<!--[\s\S]*?(?:-->|$)/g, '').matchAll(/<(\/?)([a-z][a-z0-9-]*)\b(?:[^<>"']|"[^"]*"|'[^']*')*?(\/?)>/gi)) {
    const name = m[2].toLowerCase();
    if (VOID.test(name) || m[3]) continue;
    if (!m[1]) open.push(name);
    else if (open.pop() !== name) return false;
  }
  return !open.length;
}
// `cmpMark`: not a word of the document (flattenTokenText() in md2doc.js passes over it).
const htmlToken = (text) => ({ type: 'html', raw: '', text, block: false, pre: false, cmpMark: true });
const openTag = (cls, id) => htmlToken('<' + cls + ' data-c="' + id + '">');
const numTag = (was) => '<span class="cmp-num" title="舊版：' + esc(was || '沒有編號') + '">';
const closeTag = (cls) => htmlToken('</' + cls + '>');

// Every text of `tokens` in one mark; anchors of the old side go, their ids belong to the new one.
function wrapAll(tokens, cls, id, old) {
  const atoms = atomsOf(null, null, tokens).all;
  return build(atoms.map((x) => ({ x, cls, id, old })));
}
function mergeInline(p, A, n, runs, quiet) {
  const out = [];
  const B = n.atoms;
  const goneAt = new Map(runs.map((r) => [r.n[0], r]));
  const put = (r) => {
    // The old words with what is between them (a space that does not count, an anchor).
    const from = r.o[0] < r.o[1] ? A[r.o[0]].i : 0;
    const to = r.o[0] < r.o[1] ? A[r.o[1] - 1].i : -1;
    for (let k = from; k <= to; k++) out.push({ x: p.all[k], cls: 'del', id: r.id, old: true });
  };
  let v = 0;
  const done = new Set();
  const here = () => { const r = goneAt.get(v); if (r && !done.has(r)) { done.add(r); put(r); } };
  const owned = quiet.has(-1);
  n.all.forEach((x, k) => {
    if (x.seen) here();
    const r = runs.find((q) => q.n[0] < q.n[1] && k >= B[q.n[0]].i && k <= B[q.n[1] - 1].i);
    const e = { x, cls: r ? 'ins' : null, id: r ? r.id : 0 };
    if (!r && x.seen && quiet.has(v)) { e.cls = 'num'; e.was = quiet.get(v); }
    // All of 「3-1」 is one number, before the title of a heading or behind the 「圖」 of a caption.
    if (!r && x.ownNum && owned) { e.cls = 'num'; e.was = quiet.get(-1); e.own = true; }
    out.push(e);
    if (x.seen) v++;
  });
  here();
  return build(out);
}
// Atoms back to tokens: what stands in the same marks goes into one, and a
// mark of ours goes around the words inside them, so nothing is ever cut.
function build(list) {
  const level = (from, to, depth) => {
    const out = [];
    for (let k = from; k < to;) {
      const c = list[k].x.marks[depth];
      let end = k + 1;
      if (c) {
        while (end < to && list[end].x.marks[depth] && (list[end].x.marks[depth] === c || (list[end].x.marks[depth].sig === c.sig && (list[end].cls !== list[end - 1].cls)))) end++;
        const inner = level(k, end, depth + 1);
        if (c.open) out.push(htmlToken(list[k].old ? noId(c.open) : c.open), ...inner, htmlToken(c.close));
        else out.push(Object.assign({}, c.token, { tokens: inner }));
        k = end;
        continue;
      }
      while (end < to && !list[end].x.marks[depth] && list[end].cls === list[k].cls && list[end].id === list[k].id && ((list[end].was === undefined && list[k].was === undefined) || (list[end].own && list[k].own))) end++;
      const { cls, id, was } = list[k];
      const atoms = glue(list.slice(k, end).map((e) => leaf(e)).filter(Boolean));
      if (!cls || !atoms.length || list.slice(k, end).every((e) => !e.x.seen && !e.x.ownNum)) out.push(...atoms);
      else if (cls === 'num') out.push(htmlToken(numTag(was)), ...atoms, htmlToken('</span>'));
      else out.push(openTag(cls, id), ...atoms, closeTag(cls));
      k = end;
    }
    return out;
  };
  return level(0, list.length, 0);
}
// Words side by side are one text again.
function glue(tokens) {
  const out = [];
  for (const t of tokens) {
    const last = out[out.length - 1];
    if (last && last.type === 'text' && t.type === 'text' && !t.tokens && !last.tokens && last.raw === last.text && t.raw === t.text && !!last.escaped === !!t.escaped) out[out.length - 1] = Object.assign({}, last, { raw: last.raw + t.raw, text: last.text + t.text });
    else out.push(t);
  }
  return out;
}
function leaf(e) {
  const t = e.x.token;
  if (!e.old) return t;
  if (t.type === 'html') return /^<a\s|^<!--|^<\/a/i.test(t.raw) ? null : Object.assign({}, t, { text: noId(t.text), cmpOld: true });
  return t.type === 'image' ? Object.assign({}, t, { cmpOld: true }) : t;
}
// In a tight item marked draws the words without a paragraph around them.
function itemTokens(tokens, loose) {
  return tokens.map((t, i) => (t.type === 'paragraph' && (!loose || i === 0) ? Object.assign({}, t, { type: 'text' }) : t));
}

// ── words for the list ──

const decode = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function short(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  const n = max || 24;
  const chars = Array.from(t);
  return chars.length > n ? chars.slice(0, n - 1).join('') + '…' : t;
}
const arrow = (a, b) => {
  if (!a) return '新增「' + short(b) + '」';
  if (!b) return '刪除「' + short(a) + '」';
  // Two long texts that begin alike are told from where they part.
  const x = Array.from(a);
  const y = Array.from(b);
  let k = 0;
  if (x.length > 20 || y.length > 20) while (k < x.length - 1 && k < y.length - 1 && x[k] === y[k]) k++;
  const cut = (list) => (k > 8 ? '…' : '') + short(list.slice(k > 8 ? k - 4 : 0).join(''));
  return cut(x) + ' → ' + cut(y);
};
const plainOf = (list, [i, j]) => list.slice(i, j).map((x) => x.plain).join('');
const CJK_CHAR = /^[\u2e80-\u2fff\u3040-\u9fff\uf900-\ufaff]$/;
// 「非同步」 → 「同步」 says more than 「非」 gone: a short change inside a Chinese
// word is told with the characters beside it.
function wordText(A, o, B, n, gone, come) {
  if (gone && come) return gone.replace(/\s+/g, '') === come.replace(/\s+/g, '') ? '「' + short(come) + '」的格式或連結' : arrow(gone, come);
  const one = gone ? A : B;
  const at = gone ? o : n;
  const text = (gone || come).trim();
  if (!text) return gone ? '刪除空格或換行' : '新增空格或換行';
  const all = (x) => x.key && CJK_CHAR.test(x.plain);
  if (Array.from(text).length <= 2 && one.slice(at[0], at[1]).every(all)) {
    let tail = '';
    for (let k = at[1]; k < one.length && tail.length < 2 && all(one[k]); k++) tail += one[k].plain;
    let lead = '';
    if (!tail) for (let k = at[0] - 1; k >= 0 && lead.length < 2 && all(one[k]); k--) lead = one[k].plain + lead;
    if (tail || lead) return gone ? lead + text + tail + ' → ' + lead + tail : lead + tail + ' → ' + lead + text + tail;
  }
  return gone ? arrow(text, '') : arrow('', text);
}
function codeText(a, b) {
  const A = codeAtoms(a);
  const B = codeAtoms(b);
  const { runs } = wordRuns(A, B);
  return runs.length === 1 ? arrow(plainOf(A, runs[0].o).trim(), plainOf(B, runs[0].n).trim()) : '修改 1 行程式碼';
}
function codeAtoms(line) {
  const out = [];
  for (const m of line.matchAll(/\s+|[\p{L}\p{N}_$]+|[^\s]/gu)) out.push({ key: m[0], plain: m[0], size: m[0].trim().length, s: m.index, e: m.index + m[0].length, marks: [] });
  return out;
}
const rangeOf = (x) => ({ line: x.root, end: x.root + (x.e - x.s), col: 0, endCol: 0 });
const span = (s, e) => ({ line: s.line, col: s.col, end: e.line + 1, endCol: e.col });
// An item's lines with the marker and the indent of the list they go into.
function likeSibling(lines, item, sibling) {
  if (!sibling) return lines;
  const M = /^([ \t]*)([-*+]|\d{1,9}[.)])/;
  const a = M.exec(item.first);
  const b = M.exec(sibling.first);
  if (!a || !b) return lines;
  const by = b[1].length - a[1].length;
  return lines.map((l, i) => {
    let t = l;
    const m = i === 0 ? M.exec(l) : lines.length > 1 && M.exec(l);
    if (m && m[1].length === a[1].length) {
      const mark = /\d/.test(m[2]) ? m[2].slice(0, -1) + (/\d/.test(b[2]) ? b[2].slice(-1) : m[2].slice(-1)) : /\d/.test(b[2]) ? m[2] : b[2];
      t = m[1] + mark + l.slice(m[0].length);
    }
    if (!by || !t.trim()) return t;
    return by > 0 ? ' '.repeat(by) + t : t.replace(new RegExp('^ {0,' + -by + '}'), '');
  });
}
// The lines of one item with another number in front; what stands under its words moves along when that is wider or narrower.
function numberedAs(lines, n) {
  const was = /^([ \t]*)(\d{1,9})/.exec(lines[0]);
  if (!was) return lines;
  const by = String(n).length - was[2].length;
  return lines.map((l, i) => {
    if (!i) return was[1] + n + l.slice(was[0].length);
    if (!by || !l.trim()) return l;
    return by > 0 ? ' '.repeat(by) + l.replace(/^( *)\t/, '$1    ') : l.replace(new RegExp('^ {0,' + -by + '}'), '');
  });
}
const pipes = (cells) => '|' + cells.join('|') + '|';

// The text with one change's edit made.
function applyEdit(lines, edit) { return lines.slice(0, edit.start).concat(edit.lines, lines.slice(edit.end)); }

module.exports = { compare, applyEdit, closesItself, numTag, commonPairs, wordRuns, lexDocument, codeAtoms, captions, numbering, marked };
