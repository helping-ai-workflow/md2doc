'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageHeldWrites` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageHeldWrites = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A block was left for another one and the render of its write failed. The caret
// stays where the user went: put back into the block that was left, it took the
// keys typed next with it. What could not be written is held as a pending
// structure is (setPendingStructure() in client.js): it stays on the screen, the
// draft holds it, and the next write takes it along.
//
// Several can be held (every block left while the server is away). Each part
// writes itself over the state the parts before it left, by block id.
//
// State read: lines, blocks, currentBurst, pendingStructure.
// State written: nothing.
// Gives: holdFailedBurst.
function create(page) {
  const {
    pageState, inlineMd, setPendingStructure, setPendingListRun, endBurstWithoutResolve, planBurstWrite,
    isEmptiedParagraph, commitEdit, commitRangeEdit, commitRangeRemoval, commitInsertionAt, transientCommitMd,
    transientAnchorEl, isListParaEl, blockOwnsNoLine, listRunOf, closestLiBlock, bystanderCarryOver,
  } = page;
  const { changedRun } = window.md2docMdPane;
  const NO_STACK = { push() {} };
  const next = (st, r) => (r && r.op
    ? { lines: r.lines, blocks: r.blocks, stack: NO_STACK, ops: st.ops.concat([r.op]) } : st);
  // Where a line of the document is after the parts written so far.
  const lineNow = (st, line) => st.ops.reduce((l, op) => (op.endLine < l ? l + op.after.length - op.before.length : l), line);

  // One of client.js's own pending structures, as a part.
  function partOf(ps) {
    return {
      surfaces: ps.surfaces,
      covers: (el) => (ps.covers ? ps.covers(el) : ps.surfaces.indexOf(el) !== -1),
      write(st, whole) {
        const w = ps.serialize({ typedIds: whole.typedIds });
        const from = lineNow(st, ps.range.startLine);
        let to = lineNow(st, ps.range.endLine);
        if (ps.typed) {
          const first = commitEdit(st, ps.typed.blockId, ps.typed.text);
          if (first.op) to += first.op.after.length - first.op.before.length;
          st = next(st, first);
        }
        const out = next(st, w.text === null ? commitRangeRemoval(st, from, to)
          : commitRangeEdit(st, from, to, w.text, { carriesGap: w.carriesGap === true }));
        if (!w.lineMap) return out;
        const by = from - ps.range.startLine;
        out.blocks = out.blocks.map((b) => (b.id in w.lineMap.ids ? Object.assign({}, b, { startLine: w.lineMap.ids[b.id] + by }) : b));
        if (w.lineMap.provisional !== null && w.lineMap.provisional !== undefined) out.provisional = w.lineMap.provisional + by;
        return out;
      },
    };
  }
  function burstPart(burst) {
    const root = burst.editEl;
    return {
      surfaces: [root],
      covers: (el) => root.contains(el),
      write(st) {
        const plan = planBurstWrite(st, burst, root);
        return plan.refused ? st : next(st, plan.result);
      },
    };
  }
  function transientPart(burst) {
    return {
      surfaces: [burst.editEl],
      covers: (el) => el === burst.editEl,
      write(st) {
        const anchor = transientAnchorEl(burst.blockEl);
        const md = transientCommitMd(inlineMd.serializeInline(burst.editEl).md, inlineMd.escapeBlockStarts);
        if (md === '') return st;
        const r = commitInsertionAt(st, anchor ? Number(anchor.getAttribute('data-block-id')) : null, md.split('\n'));
        const out = next(st, r);
        if (r.op) out.provisional = r.newStartLine;
        return out;
      },
    };
  }

  let held = { slot: null, parts: [] };
  function base() { return { lines: pageState.lines, blocks: pageState.blocks, stack: NO_STACK, ops: [] }; }
  // The parts over the document as it is: the run of lines they change (at least
  // one line, so the range is never empty), and the text of it.
  function written(parts, whole) {
    const from = base();
    const st = parts.reduce((s, p) => { const was = s.provisional; const o = p.write(s, whole); if (o.provisional === undefined && was !== undefined) o.provisional = was; return o; }, from);
    const run = changedRun(from.lines, st.lines) || { from: 1, to: 0 };
    let start = run.from;
    let end = run.to;
    if (end < start) { if (start > 1) start--; else end = Math.min(1, from.lines.length); }
    const ids = {};
    st.blocks.forEach((b) => { ids[b.id] = b.startLine; });
    return { range: { startLine: start, endLine: end },
      text: st.lines.slice(start - 1, end + st.lines.length - from.lines.length).join('\n'),
      lineMap: { ids, provisional: st.provisional === undefined ? null : st.provisional } };
  }
  function setHeld(parts) {
    const w0 = written(parts, { typedIds: new Set() });
    setPendingStructure(w0.range.startLine, w0.range.endLine, [].concat(...parts.map((p) => p.surfaces)), (ps) => {
      const w = written(parts, ps);
      ps.range = w.range; // what is written can have grown since
      ps.before = pageState.lines.slice(w.range.startLine - 1, w.range.endLine).join('\n');
      return { text: w.text, lineMap: w.lineMap, carriesGap: true };
    }, (el) => !!el && parts.some((p) => p.covers(el)));
    held = { slot: pageState.pendingStructure, parts };
  }

  // Holds what `burst` could not write. False when it cannot be held: the caller
  // goes back to the block, which says why.
  function holdFailedBurst(burst) {
    if (!burst.renderFailed || pageState.currentBurst !== burst || !burst.editEl.isConnected) return false;
    const prior = pageState.pendingStructure;
    const before = !prior ? [] : prior === held.slot ? held.parts : [partOf(prior)];
    let part;
    if (burst.transient) {
      const anchor = transientAnchorEl(burst.blockEl);
      if (isListParaEl(burst.blockEl) || (anchor && blockOwnsNoLine(anchor)) ||
          inlineMd.serializeInline(burst.editEl).unsupported.length) return false;
      part = transientPart(burst);
    } else {
      if (isEmptiedParagraph(burst, burst.editEl)) return false;
      const plan = planBurstWrite({ lines: pageState.lines, blocks: pageState.blocks, stack: NO_STACK }, burst, burst.editEl);
      if (plan.refused || !plan.result.op) return false;
      if (plan.map) {
        // A list is written as one run: another item typed in meanwhile is in it.
        const item = closestLiBlock(burst.editEl);
        const run = listRunOf(item);
        const op = plan.result.op;
        setPendingListRun(run, { startLine: op.startLine, endLine: op.endLine }, bystanderCarryOver(run, item) || {});
        const own = pageState.pendingStructure;
        endBurstWithoutResolve();
        if (before.length) setHeld(before.concat([partOf(own)]));
        return true;
      }
      part = burstPart(burst);
    }
    endBurstWithoutResolve();
    setHeld(before.concat([part]));
    return true;
  }

  return {
    holdFailedBurst,
  };
}

return { create };

});
