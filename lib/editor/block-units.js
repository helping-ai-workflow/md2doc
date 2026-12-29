'use strict';
/* What one press on a block takes with it, and how far one step moves it. Pure:
   plain records in, indices out. Interpolated raw into a <script> tag by
   server.js, so it must never contain a closing script tag.

   A record is { type, indent, para, blank, text }: `blank` is a blank row, `para` marks a list item's
   continuation paragraph (its indent is one more than its item's), `text` is
   the block's own source and is only read for html and paragraph blocks. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docBlockUnits = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
  const TAG = /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  // Text in which a tag is not a tag.
  const INERT = [/<!--[\s\S]*?(?:-->|$)/g, /<(script|style|textarea|pre)\b[\s\S]*?(?:<\/\1\s*>|$)/gi];

  function tagsOf(rec) {
    if (!rec || !rec.text || (rec.type !== 'html' && (rec.type !== 'paragraph' || rec.para))) return [];
    let text = rec.text;
    if (rec.type === 'paragraph') text = text.replace(/\\</g, '').replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, '');
    INERT.forEach((re) => { text = text.replace(re, ''); });
    const out = [];
    for (const m of text.matchAll(TAG)) {
      const name = m[2].toLowerCase();
      if (VOID.test(name) || (!m[1] && /\/\s*$/.test(m[3]))) continue;
      out.push({ name, close: !!m[1] });
    }
    return out;
  }

  // An html element whose content holds blank lines is several blocks. Every
  // [opener, closer] pair of block indices; a tag that never closes, or a
  // closer nothing opened, makes no pair, so its block stays on its own.
  function htmlPairs(recs) {
    const open = [];
    const pairs = [];
    recs.forEach((rec, k) => {
      tagsOf(rec).forEach((t) => {
        if (!t.close) { open.push({ name: t.name, k }); return; }
        let i = open.length - 1;
        while (i >= 0 && open[i].name !== t.name) i--;
        if (i < 0) return;
        if (open[i].k !== k) pairs.push([open[i].k, k]);
        open.length = i;
      });
    });
    return pairs;
  }

  // [i, j] grown until no pair has only one of its ends inside. A pair around
  // the whole range is left alone: a paragraph inside <details> is a block of
  // its own.
  function wholeRange(pairs, i, j) {
    for (let grew = true; grew;) {
      grew = false;
      pairs.forEach(([p, q]) => {
        const hasP = p >= i && p <= j;
        const hasQ = q >= i && q <= j;
        if (hasP === hasQ) return;
        i = Math.min(i, p);
        j = Math.max(j, q);
        grew = true;
      });
    }
    return [i, j];
  }

  const isFam = (r) => !!r && (r.type === 'li' || !!r.para);
  const depthOf = (r) => (r && Number(r.indent)) || 0;

  // The unit [i, j] and what hangs under its last list item.
  function withSubtree(recs, i, j) {
    const items = recs.slice(i, j + 1).filter((r) => r.type === 'li');
    if (!items.length || !isFam(recs[j])) return [i, j];
    const depth = Math.min(...items.map(depthOf));
    while (isFam(recs[j + 1]) && depthOf(recs[j + 1]) > depth) j++;
    return [i, j];
  }

  // One step up (dir -1) or down (1) for the unit [i, j]: past the whole
  // neighbour, i.e. an item with everything under it, or an html element with
  // its content. Where the neighbour is the edge of what the unit stands in
  // (its parent item, the <details> around it) the step leaves that.
  // { at: the record to land before (recs.length: the end), base: the list
  // depth to land at, from: the unit's first record, to: its new index }, or
  // null when there is nowhere to go. Blank rows are passed together with the
  // block behind them where stopping between would change nothing: a row beside
  // a row, and an item just outside its own list, which it would still be in.
  function stepOf(recs, pairs, i, j, dir) {
    [i, j] = withSubtree(recs, i, j);
    const isFm = (r) => !!r && r.type === 'frontMatter';
    if (i < 0 || j >= recs.length || recs.slice(i, j + 1).some(isFm)) return null;
    const src = recs.slice(i, j + 1);
    const depth = src.every(isFam) ? Math.min(...src.map(depthOf)) : 0;
    const at = (k) => (isFam(recs[k]) ? depthOf(recs[k]) : 0);
    const passRows = src.every((r) => r.blank) || (src.every(isFam) && isFam(recs[dir < 0 ? j + 1 : i - 1]));
    if (dir < 0) {
      let n = i - 1;
      while (passRows && recs[n] && recs[n].blank) n--;
      if (n < 0 || isFm(recs[n])) return null;
      while (isFam(recs[n]) && depthOf(recs[n]) > depth && isFam(recs[n - 1])) n--;
      if (!pairs.some(([p, q]) => p === n && q > j)) {
        for (let grew = true; grew;) {
          grew = false;
          pairs.forEach(([p, q]) => { if (p < n && q >= n && q < i) { n = p; grew = true; } });
        }
      }
      return { at: n, base: at(n), from: i, to: n };
    }
    let head = j + 1;
    while (passRows && recs[head] && recs[head].blank) head++;
    if (head >= recs.length) return null;
    let n = head;
    if (recs[head].type === 'li') while (isFam(recs[n + 1]) && depthOf(recs[n + 1]) > depthOf(recs[head])) n++;
    if (!pairs.some(([p, q]) => q === head && p < i)) {
      for (let grew = true; grew;) {
        grew = false;
        pairs.forEach(([p, q]) => { if (p > j && p <= n && q > n) { n = q; grew = true; } });
      }
    }
    return { at: n + 1, base: at(head), from: i, to: i + n - j };
  }

  return { htmlPairs, wholeRange, withSubtree, stepOf };
});
