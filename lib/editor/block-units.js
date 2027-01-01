'use strict';
/* What one press on a block takes with it, and how far one step moves it. Pure:
   plain records in, indices out. Interpolated raw into a <script> tag by
   server.js, so it must never contain a closing script tag.

   A record is { type, indent, para, blank, text }: `blank` is a blank row, `para` marks a list item's
   continuation paragraph (its indent is one more than its item's), `text` is
   the block's own source and is only read for html, paragraph and li blocks. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docBlockUnits = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  // Elements that hold blocks. An inline tag, or one left open in a sentence,
  // holds nothing past its own block.
  const HOLDS = /^(address|article|aside|blockquote|caption|center|details|dd|div|dl|dt|fieldset|figcaption|figure|footer|form|header|li|main|nav|ol|p|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)$/;
  const TAG = /<(\/?)([a-z][a-z0-9-]*)((?:"[^"]*"|'[^']*'|[^'">])*)>/gi;
  // Text in which a tag is not a tag.
  const INERT = [/<!--[\s\S]*?(?:-->|$)/g, /<(script|style|textarea|pre)\b[\s\S]*?(?:<\/\1\s*>|$)/gi];
  const blank = (s) => s.replace(/[^\n]/g, ' ');

  const isFam = (r) => !!r && (r.type === 'li' || !!r.para);
  const depthOf = (r) => (r && Number(r.indent)) || 0;

  // An item's source without its code: fenced, or indented past its text.
  function withoutItemCode(text) {
    const m = /^\s*(?:[-*+]|\d{1,9}[.)])\s+/.exec(text);
    const col = m ? m[0].length : 0;
    let fence = null;
    let gap = false;
    return text.split('\n').map((line) => {
      const f = /^\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence) {
        if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
        return '';
      }
      if (f && !(f[1][0] === '`' && f[2].includes('`'))) { fence = f[1]; return ''; }
      const code = gap && /^ */.exec(line)[0].length >= col + 4;
      gap = line.trim() === '' || code;
      return code ? '' : line;
    }).join('\n');
  }

  // The tags of a block that reach past it. An opening tag counts in an html
  // block and in an item; in a sentence it is a word about a tag. A closing
  // tag counts in a sentence or an item where it starts a line or ends the
  // block (`- two</details>`; one on a line of its own below a list is a block
  // of its own, lib/task-items.js).
  function tagsOf(rec) {
    if (!rec || !rec.text || !/^(html|paragraph|li)$/.test(rec.type)) return [];
    let text = rec.text;
    if (rec.type === 'li') text = withoutItemCode(text);
    if (rec.type !== 'html') text = text.replace(/\\</g, '  ').replace(/(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, blank);
    INERT.forEach((re) => { text = text.replace(re, blank); });
    const out = [];
    for (const m of text.matchAll(TAG)) {
      const name = m[2].toLowerCase();
      if (!HOLDS.test(name) || (!m[1] && /\/\s*$/.test(m[3]))) continue;
      const lineStart = /(?:^|\n)[ \t]*$/.test(text.slice(0, m.index));
      const atEnd = !text.slice(m.index).replace(TAG, '').trim();
      out.push({ name, close: !!m[1], counts: rec.type === 'html' || (m[1] ? lineStart || atEnd : isFam(rec)) });
    }
    // Closed in the same block: whatever its place.
    const left = [];
    out.forEach((t) => {
      const o = t.close ? left.map((x) => !x.close && x.name === t.name).lastIndexOf(true) : -1;
      if (o < 0) left.push(t);
      else left.splice(o, 1);
    });
    return left.filter((t) => t.counts);
  }

  // An html element whose content holds blank lines is several blocks. Every
  // [opener, closer] pair of block indices; a tag that never closes, or a
  // closer nothing opened, makes no pair, so its block stays on its own.
  //
  // One opened in a list item ends with that item: it makes no pair (the list
  // moves by items), and its closer is not taken for one further out.
  function htmlPairs(recs) {
    let open = [];
    const pairs = [];
    recs.forEach((rec, k) => {
      if (!isFam(rec) && !rec.blank) open = open.filter((o) => o.depth === null);
      else if (rec.type === 'li') open = open.filter((o) => o.depth === null || o.depth < depthOf(rec));
      tagsOf(rec).forEach((t) => {
        if (!t.close) { open.push({ name: t.name, k, depth: isFam(rec) ? depthOf(rec) : null }); return; }
        let i = open.length - 1;
        while (i >= 0 && open[i].name !== t.name) i--;
        if (i < 0) return;
        if (open[i].depth === null && open[i].k !== k) pairs.push([open[i].k, k]);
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

  // [i, j] with the caption of every figure and table in it. `units` are
  // { at: the figure's index, lo, hi: with its caption }. A caption alone stays alone.
  function withCaptions(units, i, j) {
    units.forEach((u) => { if (u.at >= i && u.at <= j) { i = Math.min(i, u.lo); j = Math.max(j, u.hi); } });
    return [i, j];
  }

  // The place in front of `at`. Between a figure and its caption nothing is dropped:
  // above the figure it is the place above both, below the figure the one below both.
  function besideCaption(units, at) {
    const u = units.find((x) => at > x.lo && at <= x.hi);
    return !u ? at : at <= u.at ? u.lo : u.hi + 1;
  }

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
      // Code right below its item's text stays there: the first child under it goes above the item.
      if (src.every(isFam) && recs[n].held && depthOf(recs[n]) === depth) {
        let p = n;
        while (recs[p] && recs[p].para && depthOf(recs[p]) === depth) p--;
        if (recs[p] && recs[p].type === 'li' && depthOf(recs[p]) < depth) n = p;
      }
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

  // Where a drop in front of `at` lands. What an item holds (its code, its later
  // paragraphs) belongs to that item: nothing is put between the two. An item
  // dropped above what stands below the child items becomes the last of those (at
  // that depth, `base`); everything else goes below all of it.
  function landingOf(recs, at, item) {
    while (recs[at] && recs[at].para) {
      const above = recs[at - 1];
      const own = !above || depthOf(above) < depthOf(recs[at]) || (above.para && depthOf(above) === depthOf(recs[at]));
      if (item && !own) return { at, base: depthOf(recs[at]) };
      at++;
    }
    return { at, base: undefined };
  }

  return { landingOf, htmlPairs, wholeRange, withCaptions, besideCaption, withSubtree, stepOf };
});
