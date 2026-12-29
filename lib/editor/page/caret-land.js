'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaretLand` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaretLand = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Where the caret goes after a gesture that redrew what it stood in.
//
// State read: nothing.
// State written: nothing.
// Gives: burstStep.

// Where the text that `now` has and `was` had otherwise ends in `now`: between
// their common start and their common end. null when the two are the same.
function changeEnd(now, was) {
  if (now === was) return null;
  const most = Math.min(now.length, was.length);
  let head = 0;
  while (head < most && now[head] === was[head]) head++;
  let tail = 0;
  while (tail < most - head && now[now.length - 1 - tail] === was[was.length - 1 - tail]) tail++;
  return { head, end: now.length - tail };
}

function create(page) {
  const {
    surfaceUnits, placeCaretAtUnit, placeCaretAtEnd, caretPlaceIn,
  } = page;

  // Around a step of a burst's own history, which redraws the surface (or the
  // whole table) in place. `const land = burstStep(root)` before it, and after
  // it land(back): the caret goes to the end of what the step changed, in a
  // table to the first cell an undo changed and the last one a redo did; a step
  // that changed no text (bold) leaves it where it was. Returns the surface.
  function burstStep(root) {
    const cells = (el) => Array.prototype.map.call(el.rows || [], (tr) => Array.prototype.slice.call(tr.cells));
    const textsOf = () => (root.rows ? cells(root).map((row) => row.map((c) => surfaceUnits(c).text)) : [[surfaceUnits(root).text]]);
    const was = textsOf();
    const sel = window.getSelection();
    const place = sel.focusNode && root.contains(sel.focusNode)
      ? caretPlaceIn(root.closest('.ed-block'), sel.focusNode, sel.focusOffset) : null;
    const flat = [].concat.apply([], cells(root));
    const held = root.rows && sel.focusNode ? flat.findIndex((c) => c.contains(sel.focusNode)) : -1;
    return (back) => {
      const now = textsOf();
      const changed = [];
      now.forEach((row, r) => row.forEach((text, c) => {
        if (text !== ((was[r] || [])[c] || '')) changed.push([r, c]);
      }));
      const hit = changed[back ? 0 : changed.length - 1];
      const all = [].concat.apply([], cells(root));
      const surface = !root.rows ? root : hit ? root.rows[hit[0]].cells[hit[1]]
        : all[Math.max(0, Math.min(held, all.length - 1))];
      if (!surface) return null;
      surface.focus({ preventScroll: true });
      const text = surfaceUnits(surface).text;
      const at = hit ? changeEnd(text, (was[hit[0]] || [])[hit[1]] || '').end : place ? place.offset : text.length;
      if (at < text.length) placeCaretAtUnit(surface, at, false);
      else placeCaretAtEnd(surface);
      return surface;
    };
  }

  return {
    burstStep,
  };
}

return { create, changeEnd };
});
