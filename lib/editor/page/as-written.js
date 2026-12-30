'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageAsWritten` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageAsWritten = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// An edited text is written in the author's own spelling wherever only the
// spelling differs (lib/editor/keep-md.js). Every commit of typed text asks
// here with the source lines it replaces; a source box never does.
//
// Document: blocks, lines.
// State read: nothing.
// State written: nothing.
// Gives: asWritten, listAsWritten, listSource.
function create(page) {
  const { docState, keepMd, listMd, mdBlank, blockRecOf } = page;

  let defsOf = null; // the `lines` the definitions were read from
  let defs = '';
  function linkDefs() {
    if (defsOf !== docState.lines) {
      defsOf = docState.lines;
      defs = keepMd.linkDefs(defsOf);
    }
    return defs;
  }
  // `text` is about to replace the lines startLine..endLine.
  function asWritten(startLine, endLine, text) {
    if (!text || endLine < startLine || endLine - startLine > 400) return text;
    const src = docState.lines.slice(startLine - 1, endLine).join('\n');
    // Four columns in, an item or its paragraph on its own reads as code: read without the lead.
    const rec = docState.blocks.find((b) => b.startLine === startLine);
    const inList = !!rec && rec.endLine === endLine && !rec.held && (rec.type === 'li' || !!rec.listPara);
    const cut = (t) => (inList ? /^[ \t]*/.exec(t)[0].length : 0);
    return text.slice(0, cut(text)) + keepMd.keepSpelling(src.slice(cut(src)), text.slice(cut(text)), linkDefs());
  }

  // A serialized run ({ md, lineMeta }): the items written from the page (not
  // the carried ones, which are the source already). An item with no source
  // of its own is the second half of the one above it (Enter).
  const MAX_ITEMS = 8;
  function listAsWritten(out, carried) {
    if (!carried || !out.md) return out;
    const md = out.md.split('\n');
    const own = [];
    let rec = null;
    out.lineMeta.forEach((m, i) => {
      const last = own[own.length - 1];
      if (m.blank) return;
      if (last && last.id === m.blockId && last.to === i - 1) { last.to = i; return; }
      const id = m.blockId;
      if (id !== null && id !== undefined) rec = carried[id] ? null : docState.blocks.find((b) => b.id === Number(id));
      if (rec) own.push({ id, from: i, to: i, rec });
      else own.push({ id, from: i, to: i, rec: null });
    });
    const mine = own.filter((g) => g.rec);
    if (!mine.length || mine.length > MAX_ITEMS) return out;
    mine.forEach((g) => {
      const own = md.slice(g.from, g.to + 1).join('\n');
      const text = asWritten(g.rec.startLine, g.rec.endLine, own);
      // A comment that is in the item's second half by now is not the first's too.
      const twice = (text.match(/<!--[\s\S]*?-->/g) || []).some((c) => !own.includes(c) && out.md.includes(c));
      md.splice(g.from, g.to - g.from + 1, ...(twice ? own : text).split('\n'));
    });
    return Object.assign({}, out, { md: md.join('\n') });
  }

  // What serializeBlocks() (list-md.js) asks of the file: the empty lines between
  // two items that are neighbours there, how an item is written, and the code it holds.
  const listSource = {
    // The item new items right above a child of it were split off from.
    splitFrom(rec, prevEl) {
      if (blockRecOf(prevEl) || prevEl.getAttribute('data-block-type') !== 'li') return null;
      let at = prevEl;
      while (at && !blockRecOf(at)) at = at.previousElementSibling;
      const from = at && blockRecOf(at);
      return from && from.type === 'li' && rec.indent > from.indent ? from : null;
    },
    gapBefore(el, prevEl) {
      const rec = blockRecOf(el);
      const prev = rec && prevEl ? blockRecOf(prevEl) || listSource.splitFrom(rec, prevEl) : null;
      if (!rec || !prev || docState.blocks[docState.blocks.indexOf(rec) - 1] !== prev) return null;
      const gap = docState.lines.slice(prev.endLine, rec.startLine - 1);
      return gap.every(mdBlank) ? gap : null;
    },
    sourceOf(el) {
      const rec = blockRecOf(el);
      return rec ? listMd.sourceOf(docState.lines, docState.blocks, rec) : null;
    },
    // A pasted list, the way the list it goes in is written.
    pastedBelow(lines, el) {
      return el.getAttribute('data-block-type') === 'li' ? listMd.writtenBelow(lines, listSource.sourceOf(el)) : lines;
    },
    heldOf(el) {
      const rec = blockRecOf(el);
      return rec ? listMd.heldSource(docState.lines, docState.blocks, rec) : null;
    },
  };

  return {
    asWritten, listAsWritten, listSource,
  };
}

return { create };
});
