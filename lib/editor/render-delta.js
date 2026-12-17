'use strict';
/* v3.30.0 (perf): POST /api/render answers with what changed.

   A render is { parts, blocks, toc }. On a spec-sized document that is about
   1 MB of JSON, and a commit usually changes one or two blocks of it. The
   server keeps the last few renders it sent (by a `render` number) and, when
   the page names the one it holds as `base`, answers with a delta against it
   instead; the page rebuilds the full render from its own copy of that base
   and goes through exactly the code it ran on a full answer (patchmap, the
   patch or the full redraw), so everything downstream sees the same `j`.

   The delta is trusted only because the server proves it first: after
   `encode` it runs `decode` on its own copy of the base and sends the delta
   only when the result equals the render it computed, part for part (===)
   and blocks / toc as JSON. Anything else (no base, an evicted base, a
   decode that differs) answers with the full render, as before v3.30.0.

   Shapes (all three arrays use the same prefix / suffix / middle form):
     parts:    a kept suffix part is the base part with each data-block-id
               moved by idDelta (shiftBlockIds), the rest verbatim;
     blocks:   a kept suffix block is the base block with id + idDelta and
               startLine / endLine + lineDelta;
     toc:      sections as an array delta; html / chapters only when changed.

   UMD like patchmap.js: require-able in node (the server and the unit test),
   injected into the edit page as window.md2docRenderDelta. Interpolated raw
   into a <script>, so never a closing script tag in it. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docRenderDelta = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const BLOCK_ID_ATTR = / data-block-id="(\d+)"/g;
  function shiftBlockIds(part, delta) {
    if (!delta) return part;
    return String(part).replace(BLOCK_ID_ATTR, function (m, n) {
      return ' data-block-id="' + (Number(n) + delta) + '"';
    });
  }

  function shiftBlock(b, idDelta, lineDelta) {
    const c = Object.assign({}, b);
    c.id = b.id + idDelta;
    c.startLine = b.startLine + lineDelta;
    c.endLine = b.endLine + lineDelta;
    return c;
  }
  function copyObj(o) { return Object.assign({}, o); }

  // Longest equal prefix, then longest equal suffix of what is left, by
  // `same(oldEl, newEl)`. `mid` is the new array's middle, verbatim.
  function arrayDelta(oldArr, newArr, same) {
    const oldN = oldArr.length, newN = newArr.length;
    let pre = 0;
    while (pre < oldN && pre < newN && same(oldArr[pre], newArr[pre], true)) pre++;
    let suf = 0;
    while (suf < oldN - pre && suf < newN - pre &&
           same(oldArr[oldN - 1 - suf], newArr[newN - 1 - suf], false)) suf++;
    return { pre: pre, suf: suf, mid: newArr.slice(pre, newN - suf) };
  }
  function applyArrayDelta(oldArr, d, keepPrefix, keepSuffix) {
    const out = [];
    for (let i = 0; i < d.pre; i++) out.push(keepPrefix(oldArr[i]));
    for (let i = 0; i < d.mid.length; i++) out.push(d.mid[i]);
    for (let i = oldArr.length - d.suf; i < oldArr.length; i++) out.push(keepSuffix(oldArr[i]));
    return out;
  }

  function sameJson(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

  // base / next: { parts, blocks, toc }. Returns the delta, or null when
  // either is not a render this module understands.
  function encode(base, next) {
    if (!base || !next) return null;
    if (!Array.isArray(base.parts) || !Array.isArray(next.parts)) return null;
    if (!Array.isArray(base.blocks) || !Array.isArray(next.blocks)) return null;
    if (base.parts.length !== base.blocks.length || next.parts.length !== next.blocks.length) return null;
    const idDelta = next.parts.length - base.parts.length;
    const parts = arrayDelta(base.parts, next.parts, function (o, n, isPrefix) {
      return isPrefix ? o === n : shiftBlockIds(o, idDelta) === n;
    });
    // The line shift is read off the last blocks of the two renders (a
    // suffix block moved by an insertion or a deletion above it moves by
    // the same number of lines as the document's tail).
    const ob = base.blocks, nb = next.blocks;
    const lineDelta = (ob.length && nb.length) ? nb[nb.length - 1].endLine - ob[ob.length - 1].endLine : 0;
    const blocks = arrayDelta(ob, nb, function (o, n, isPrefix) {
      return isPrefix ? sameJson(o, n) : sameJson(shiftBlock(o, idDelta, lineDelta), n);
    });
    const bt = base.toc || null, nt = next.toc || null;
    let toc = null;
    if (nt && bt && Array.isArray(nt.sections) && Array.isArray(bt.sections)) {
      toc = { sections: arrayDelta(bt.sections, nt.sections, sameJson) };
      if (nt.html !== bt.html) toc.html = nt.html;
      if (nt.chapters !== bt.chapters) toc.chapters = nt.chapters;
    } else if (nt) {
      toc = { whole: nt };
    }
    return { n: next.parts.length, idDelta: idDelta, lineDelta: lineDelta, parts: parts, blocks: blocks, toc: toc };
  }

  // The full render the delta describes, built from `base` WITHOUT sharing
  // an object with it: the page keeps `base` as the next request's base, and
  // the rest of the editor is free to change what it is handed. Returns null
  // when the delta does not fit the base.
  function decode(base, d) {
    if (!base || !d || !d.parts || !d.blocks) return null;
    if (!Array.isArray(base.parts) || !Array.isArray(base.blocks)) return null;
    if (d.parts.pre + d.parts.suf > base.parts.length) return null;
    if (d.blocks.pre + d.blocks.suf > base.blocks.length) return null;
    const parts = applyArrayDelta(base.parts, d.parts,
      function (p) { return p; },
      function (p) { return shiftBlockIds(p, d.idDelta); });
    const blocks = applyArrayDelta(base.blocks, d.blocks, copyObj,
      function (b) { return shiftBlock(b, d.idDelta, d.lineDelta); });
    if (parts.length !== d.n || blocks.length !== d.n) return null;
    let toc;
    if (!d.toc) toc = undefined;
    else if (d.toc.whole) toc = d.toc.whole;
    else {
      const bt = base.toc;
      if (!bt || !Array.isArray(bt.sections)) return null;
      if (d.toc.sections.pre + d.toc.sections.suf > bt.sections.length) return null;
      toc = {
        html: ('html' in d.toc) ? d.toc.html : bt.html,
        chapters: ('chapters' in d.toc) ? d.toc.chapters : bt.chapters,
        sections: applyArrayDelta(bt.sections, d.toc.sections, copyObj, copyObj),
      };
    }
    return { parts: parts, blocks: blocks, toc: toc };
  }

  // A copy of a render to keep as a base: its own arrays and objects, so
  // nothing done to the render the editor applies can change it.
  function snapshot(r) {
    return {
      parts: r.parts.slice(),
      blocks: r.blocks.map(copyObj),
      toc: r.toc ? { html: r.toc.html, chapters: r.toc.chapters,
        sections: Array.isArray(r.toc.sections) ? r.toc.sections.map(copyObj) : r.toc.sections } : r.toc,
    };
  }

  // The server's proof: decode(base, delta) is the render, exactly.
  function decodesTo(base, d, next) {
    const got = decode(base, d);
    if (!got) return false;
    if (got.parts.length !== next.parts.length) return false;
    for (let i = 0; i < got.parts.length; i++) if (got.parts[i] !== next.parts[i]) return false;
    return sameJson(got.blocks, next.blocks) && sameJson(got.toc, next.toc);
  }

  return {
    shiftBlockIds: shiftBlockIds, encode: encode, decode: decode,
    snapshot: snapshot, decodesTo: decodesTo,
  };
});
