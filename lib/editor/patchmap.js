'use strict';
/* UMD, same shape as convert-md.js / lineops.js: require-able in node for the
   unit tests, and injected into the editor page as `window.md2docPatchmap`
   (lib/editor/server.js). client.js is inlined as a plain <script>, not
   bundled, so a bare require() here would be undefined in the browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPatchmap = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  // The ONLY normalisation applied before comparing two part strings.
  //
  // `data-block-id` is a POSITIONAL ordinal — blockmap.js:170 starts a shared
  // { v: 0 } box and :141/:179 do `id: nextId.v++`, so `blocks[i].id === i` is
  // an identity. Any edit that changes the BLOCK COUNT therefore rewrites the
  // id of every part after the edit point, and without this strip the suffix
  // never matches and the widen swallows the document to its end (measured:
  // keepSuffix 0 vs 14 on the same edit).
  //
  // It is the ONLY field that may be normalised away: no CSS rule anywhere
  // keys on it (grep data-block-id lib/md2doc.js hits only the two emit sites,
  // :303 and :911), so its value changing does not change how the node paints.
  // The other renderer-owned positional attributes — data-list-start,
  // data-run-start, data-indent, data-list-type — DO change the rendering when
  // their value changes, so a mismatch there must widen. Do not extend this.
  const BLOCK_ID_RE = / data-block-id="\d+"/g;
  function stripBlockId(partStr) {
    return String(partStr).replace(BLOCK_ID_RE, '');
  }

  function patchmap(input) {
    const oldBlocks = input && input.oldBlocks;
    const newBlocks = input && input.newBlocks;
    const oldParts = input && input.oldParts;
    const newParts = input && input.newParts;

    // Structural guards. `oldParts` is absent on the first render of a session
    // (the bootstrap payload carries no parts — see the plan's Task C), which
    // is a legitimate fallback, not an error.
    if (!Array.isArray(oldParts) || !Array.isArray(newParts)) return null;
    if (!Array.isArray(oldBlocks) || !Array.isArray(newBlocks)) return null;
    if (oldParts.length !== oldBlocks.length) return null;
    if (newParts.length !== newBlocks.length) return null;

    const oldN = oldParts.length;
    const newN = newParts.length;
    const o = oldParts.map(stripBlockId);
    const n = newParts.map(stripBlockId);

    // v3.51.0: `input.touch(i, j)` (optional) says of a part that differs whether
    // the page can bring the kept block of old part i to new part j by itself (a
    // number that moved, page/numbers.js): then it counts as kept. A number far
    // below an inserted figure would otherwise widen the span over all between.
    const touch = input.touch || (() => false);
    let keepPrefix = 0;
    while (keepPrefix < oldN && keepPrefix < newN && (o[keepPrefix] === n[keepPrefix] || touch(keepPrefix, keepPrefix))) keepPrefix++;

    let keepSuffix = 0;
    while (
      keepSuffix < oldN - keepPrefix &&
      keepSuffix < newN - keepPrefix &&
      (o[oldN - 1 - keepSuffix] === n[newN - 1 - keepSuffix] || touch(oldN - 1 - keepSuffix, newN - 1 - keepSuffix))
    ) keepSuffix++;

    // The middle is a single contiguous covering interval by construction:
    // prefix and suffix are a true prefix and a true suffix, so everything
    // between them is replaced even if some of it happened to be unchanged.
    // An insertion yields oldEnd === oldStart - 1 (a zero-width span).
    const oldStart = keepPrefix;
    const oldEnd = oldN - keepSuffix - 1;

    return {
      keepPrefix: keepPrefix,
      keepSuffix: keepSuffix,
      replaceSpan: {
        oldStart: oldStart,
        oldEnd: oldEnd,
        newParts: newParts.slice(keepPrefix, newN - keepSuffix),
      },
      // Applied by the caller to every KEPT SUFFIX node, rewriting its
      // data-block-id to oldId + idDelta. The prefix never needs it: id is the
      // index, and the prefix occupies 0..k-1 in both arrays.
      idDelta: newN - oldN,
    };
  }

  // The plan grown until the gap after the real child `after` (a child the last
  // render did not draw stands in it) touches the replaced span, for each of
  // `afters`: text typed at the start of a split's right half reads as a new
  // block BEFORE that half, a span one block short of it. null when that takes
  // more than GROW_MAX kept blocks on a side (the edit is somewhere else).
  const GROW_MAX = 3;
  function cover(plan, afters, newParts) {
    if (!plan || !afters.length) return plan;
    const s = plan.replaceSpan;
    const up = Math.max(0, s.oldStart - 1 - Math.min.apply(null, afters));
    const down = Math.max(0, Math.max.apply(null, afters) - s.oldEnd);
    if (up > GROW_MAX || down > GROW_MAX || up > plan.keepPrefix || down > plan.keepSuffix) return null;
    const keepPrefix = plan.keepPrefix - up;
    const keepSuffix = plan.keepSuffix - down;
    return {
      keepPrefix: keepPrefix,
      keepSuffix: keepSuffix,
      replaceSpan: {
        oldStart: s.oldStart - up,
        oldEnd: s.oldEnd + down,
        newParts: newParts.slice(keepPrefix, newParts.length - keepSuffix),
      },
      idDelta: plan.idDelta,
    };
  }

  // A block a patch keeps is the page's own element, and a list gesture may have
  // written on it where its list or its run starts (a move hands both to the
  // item that is first now). The render says it again: `els`, one for each part.
  const STARTS = ['data-list-start', 'data-run-start'];
  function syncListStarts(els, parts) {
    parts.forEach((part, i) => {
      const el = els[i];
      if (!el || el.getAttribute('data-block-type') !== 'li') return;
      const tag = String(part).slice(0, String(part).indexOf('>'));
      STARTS.forEach((name) => {
        const want = tag.indexOf(' ' + name + '="1"') !== -1;
        if ((el.getAttribute(name) === '1') === want) return;
        if (want) el.setAttribute(name, '1'); else el.removeAttribute(name);
      });
    });
  }

  return { stripBlockId: stripBlockId, patchmap: patchmap, cover: cover, syncListStarts: syncListStarts };
});
