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
// An editor of its own (code, a formula, a diagram, a raw box, a 文件資訊 field, a
// caption) whose write failed stays open as `activeEditor`, and is a part as well
// (holdOpenEditor()) from the moment something else is typed in: a render of that
// other write alone took the editor down with what was typed in it.
//
// Document: lines, blocks.
// State read: activeEditor, currentBurst.
// State written: pendingStructure.
// A structure made while something is held (several paragraphs pasted into another
// block) joins what is held (holdStructure()): in its place, it was the end of the rest.
//
// Gives: holdFailedBurst, holdOpenEditor, holdStructure, leaveBurst, pendingCovers, pendingLanded, pendingText.
function create(page) {
  const {
    pageState, docState, setDirty, inlineMd, burstHasUncommittedEdit, setPendingStructure, setPendingListRun, endBurstWithoutResolve, planLeftBlock,
    asWritten, isQuoteBody, commitEdit, commitRangeEdit, commitRangeRemoval, commitInsertionAt, transientCommitMd,
    transientAnchorEl, isListParaEl, blockOwnsNoLine, listRunOf, closestLiBlock, bystanderCarryOver, joinHostOf,
    activeFlightSurface, switchAwayFrom, selectionSnapshotIn, restoreSelection,
  } = page;
  const { changedRun } = window.md2docMdPane;
  const NO_STACK = { push() {} };
  const next = (st, r) => (r && r.op
    ? { lines: r.lines, blocks: r.blocks, stack: NO_STACK, ops: st.ops.concat([r.op]) } : st);
  // Where a line of the document is after the parts written so far.
  const lineNow = (st, line) => st.ops.reduce((l, op) => (op.endLine < l ? l + op.after.length - op.before.length : l), line);

  // The same for the last line of a range: lines a part put in its place belong to it.
  const endNow = (st, line) => st.ops.reduce((l, op) => (op.endLine < l || (op.endLine === l && op.startLine <= l)
    ? l + op.after.length - op.before.length : l), line);

  // What a pending structure writes now: its serialize()'s answer, or { refused }
  // when something on its surfaces has no Markdown (the retry stops there and the
  // page says so). Its words are spelled as the lines they replace. A list's run and
  // the parts below say both themselves (`blocks`: where the blocks among them are then).
  function pendingText(ps) {
    const w = ps.serialize(ps);
    if (w.refused || w.whole || w.text === null || w.lineMap === null || ps.covers) return w;
    if (ps.surfaces.some((s) => (isQuoteBody(s) ? inlineMd.serializeQuoteBody(s) : inlineMd.serializeInline(joinHostOf(s))).unsupported.length)) return { refused: true };
    return Object.assign({}, w, { text: asWritten(ps.range.startLine, ps.range.endLine, w.text) });
  }

  // One of client.js's own pending structures, as a part.
  function partOf(ps) {
    return {
      surfaces: ps.surfaces,
      covers: (el) => (ps.covers ? ps.covers(el) : ps.surfaces.indexOf(el) !== -1),
      write(st, whole) {
        const w = pendingText(Object.assign({}, ps, { typedIds: whole.typedIds }));
        if (w.refused) return null;
        const from = lineNow(st, ps.range.startLine);
        let to = endNow(st, ps.range.endLine);
        if (ps.typed) {
          const first = commitEdit(st, ps.typed.blockId, ps.typed.text);
          if (first.op) to += first.op.after.length - first.op.before.length;
          st = next(st, first);
        }
        const out = next(st, w.text === null ? commitRangeRemoval(st, from, to)
          : commitRangeEdit(st, from, to, w.text, { carriesGap: w.carriesGap === true }));
        if (!w.lineMap) return out;
        const by = from - ps.range.startLine;
        out.blocks = out.blocks.map((b) => (b.id in w.lineMap.ids ? Object.assign({}, b, { startLine: w.lineMap.ids[b.id] + by,
          endLine: b.endLine + w.lineMap.ids[b.id] + by - b.startLine }) : b));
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
        const plan = planLeftBlock(st, burst, root);
        return plan.refused ? null : next(st, plan.result);
      },
    };
  }
  function transientPart(burst) {
    return {
      surfaces: [burst.editEl],
      covers: (el) => el === burst.editEl,
      write(st) {
        const anchor = transientAnchorEl(burst.blockEl);
        const read = inlineMd.serializeInline(burst.editEl);
        if (read.unsupported.length) return null;
        const md = transientCommitMd(read.md, inlineMd.escapeBlockStarts);
        if (md === '') return st;
        const r = commitInsertionAt(st, anchor ? Number(anchor.getAttribute('data-block-id')) : null, md.split('\n'));
        const out = next(st, r);
        if (r.op) out.provisional = r.newStartLine;
        return out;
      },
    };
  }

  // Read off the editor while it is open: what is typed in it later goes along, and
  // once it has been put back as it was there is nothing to write.
  // A caption (`ed.beside`) is a paragraph of its own above or below its block: the
  // block's lines are not its to write, and a cell of its table is typed in as ever.
  const ownEl = (ed) => (ed.beside ? ed.beside.el : ed.blockEl);
  function besidePart(st, snap, beside) {
    if (docState.lines.slice(snap.startLine - 1, snap.endLine).join('\n') !== snap.source) return null;
    const at = st.blocks.findIndex((b) => b.id === snap.blockId);
    if (at < 0) return null;
    if (!beside.above) return next(st, commitInsertionAt(st, snap.blockId, [beside.text()]));
    // In front of the block's own line: what is above it by now can be a paragraph
    // of what is held, which has no block yet.
    const line = st.blocks[at].startLine;
    const out = next(st, commitRangeEdit(st, line, line, beside.text() + '\n\n' + st.lines[line - 1]));
    const own = out.blocks.findIndex((b) => b.id === snap.blockId);
    out.blocks = out.blocks.map((b, i) => (i === own ? Object.assign({}, b, { startLine: line + 2, endLine: line + 2 + st.blocks[at].endLine - line }) : b));
    return out;
  }
  function editorPart(ed) {
    return {
      editor: ed,
      surfaces: [ed.blockEl],
      covers: (el) => el === ed.blockEl || ownEl(ed).contains(el),
      write(st) {
        const snap = pageState.activeEditor === ed && ed.hasChanges() ? ed.snapshot() : null;
        if (!snap) return st;
        if (ed.beside) return besidePart(st, snap, ed.beside);
        const from = lineNow(st, snap.startLine);
        const to = lineNow(st, snap.endLine);
        if (st.lines.slice(from - 1, to).join('\n') !== snap.source) return null;
        return next(st, ed.kind === 'raw' && !snap.range ? commitEdit(st, snap.blockId, snap.value, { verbatim: true })
          : commitRangeEdit(st, from, to, snap.value, { verbatim: true }));
      },
    };
  }

  let held = { slot: null, parts: [] };
  // What is held already, as parts.
  function partsSoFar() {
    const prior = pageState.pendingStructure;
    return !prior ? [] : prior === held.slot ? held.parts : [partOf(prior)];
  }
  function base() { return { lines: docState.lines, blocks: docState.blocks, stack: NO_STACK, ops: [] }; }
  // The parts over the document as it is: the run of lines they change (at least
  // one line, before and after), and the text of it. A part that cannot be
  // written is left out and said (`refused`): the draft holds the others.
  function written(parts, whole) {
    const from = base();
    let refused = false;
    const st = parts.reduce((s, p) => {
      const o = p.write(s, whole);
      if (!o) { refused = true; return s; }
      if (o.provisional === undefined && s.provisional !== undefined) o.provisional = s.provisional;
      return o;
    }, from);
    const run = changedRun(from.lines, st.lines) || { from: 1, to: 0 };
    let start = run.from;
    let end = run.to;
    const by = st.lines.length - from.lines.length;
    // Lines only put in, or only taken out: the line above goes along.
    if (end < start || end - start + 1 + by < 1) { if (start > 1) start--; else end = Math.min(end + 1, from.lines.length); }
    const ids = {};
    st.blocks.forEach((b) => { ids[b.id] = b.startLine; });
    return { refused, blocks: st.blocks, range: { startLine: start, endLine: end },
      text: st.lines.slice(start - 1, end + by).join('\n'),
      lineMap: { ids, provisional: st.provisional === undefined ? null : st.provisional } };
  }
  // `typedIds`: the items typed in since, whose burst a retry ended.
  function setHeld(parts, typedIds) {
    const w0 = written(parts, { typedIds });
    setPendingStructure(w0.range.startLine, w0.range.endLine, [].concat(...parts.map((p) => p.surfaces)), (ps) => {
      const w = written(parts, ps);
      ps.range = w.range; // what is written can have grown since
      ps.before = docState.lines.slice(w.range.startLine - 1, w.range.endLine).join('\n');
      return { refused: w.refused, whole: true, blocks: w.blocks, text: w.text, lineMap: w.lineMap, carriesGap: true };
    }, (el) => !!el && parts.some((p) => p.covers(el)));
    pageState.pendingStructure.typedIds = typedIds;
    held = { slot: pageState.pendingStructure, parts };
  }

  // `set` makes the pending structure of an edit just made; what was held stays held.
  function holdStructure(set) {
    const prior = pageState.pendingStructure;
    const before = partsSoFar();
    set();
    const own = pageState.pendingStructure;
    if (before.length && own !== prior) setHeld(before.concat([partOf(own)]), new Set([...prior.typedIds, ...own.typedIds]));
  }
  // Is the text of `el` written by what is held?
  function pendingCovers(el) {
    const ps = pageState.pendingStructure;
    return !!ps && !!el && (ps.covers ? ps.covers(el) : ps.surfaces.indexOf(el) !== -1);
  }

  // The editor still open with something typed in it becomes a part. `into`: the
  // surface that is about to be typed in, when that is why.
  function holdOpenEditor(into) {
    const ed = pageState.activeEditor;
    if (!ed || !ed.blockEl.isConnected || (into && ownEl(ed).contains(into)) || !ed.hasChanges() || !ed.snapshot()) return;
    const before = partsSoFar();
    if (before.some((p) => p.editor === ed)) return;
    const prior = pageState.pendingStructure;
    setHeld(before.concat([editorPart(ed)]), new Set(prior ? prior.typedIds : []));
  }

  // `ps` is in the document now. An editor among its parts is over: a render that kept
  // its block (a caption is lines below its table) left it open, to be written twice.
  function pendingLanded(ps) {
    if (ps === held.slot) held.parts.forEach((p) => { if (p.editor) p.editor.end(); });
    if (pageState.pendingStructure === ps) { pageState.pendingStructure = null; setDirty(); }
  }

  // Holds what `burst` could not write. False when it cannot be held: the caller
  // goes back to the block, which says why.
  function holdFailedBurst(burst) {
    if (!burst.renderFailed || pageState.currentBurst !== burst || !burst.editEl.isConnected) return false;
    // Only clicked: its lines are not to be written anew in the page's own spelling.
    if (!burst.transient && !burstHasUncommittedEdit()) { endBurstWithoutResolve(); return true; }
    const prior = pageState.pendingStructure;
    const before = partsSoFar();
    const typedIds = new Set(prior ? prior.typedIds : []);
    let part;
    if (burst.transient) {
      const anchor = transientAnchorEl(burst.blockEl);
      if (isListParaEl(burst.blockEl) || (anchor && blockOwnsNoLine(anchor)) ||
          inlineMd.serializeInline(burst.editEl).unsupported.length) return false;
      part = transientPart(burst);
    } else {
      const plan = planLeftBlock({ lines: docState.lines, blocks: docState.blocks, stack: NO_STACK }, burst, burst.editEl);
      if (plan.refused) return false;
      if (!plan.result.op) { endBurstWithoutResolve(); return true; } // left as it was: nothing of its own to hold
      if (plan.map) {
        // A list is written as one run: another item typed in meanwhile is in it.
        const item = closestLiBlock(burst.editEl);
        const run = listRunOf(item);
        const op = plan.result.op;
        holdStructure(() => setPendingListRun(run, { startLine: op.startLine, endLine: op.endLine }, bystanderCarryOver(run, item) || {}));
        endBurstWithoutResolve();
        return true;
      }
      part = burstPart(burst);
      typedIds.add(String(burst.blockId)); // a later edit of its list reads it on the screen
    }
    endBurstWithoutResolve();
    setHeld(before.concat([part]), typedIds);
    return true;
  }

  // The burst, or a field of its own (a link's address, a formula), is left. Not written:
  // held when the writer is in another text by now, else it has the focus again (`back`).
  function leaveBurst(back) {
    const burst = pageState.currentBurst;
    const text = burst && (burst.activeCellEl || burst.editEl);
    const at = selectionSnapshotIn(text);
    switchAwayFrom().then((ok) => {
      if (ok || !burst || pageState.currentBurst !== burst || heldForNewFocus()) return;
      if (back) { back(); return; }
      text.focus();
      restoreSelection(text, at.anchor, at.focus); // the find bar had taken it
    });
  }
  function heldForNewFocus() {
    const at = document.activeElement;
    const ed = pageState.activeEditor;
    const to = activeFlightSurface() || (ed && ed.blockEl.contains(at) ? at : null);
    return !!to && !pageState.currentBurst.editEl.contains(to) && holdFailedBurst(pageState.currentBurst);
  }

  return {
    holdFailedBurst, holdOpenEditor, holdStructure, leaveBurst, pendingCovers, pendingLanded, pendingText,
  };
}

return { create };

});
