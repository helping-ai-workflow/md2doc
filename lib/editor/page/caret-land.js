'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaretLand` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaretLand = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Where the caret goes after a gesture that redrew the page: a place in the
// SOURCE (a line and a column), found again on screen. The node the caret was
// in is gone by then, and an undo or a paste knows lines, not nodes.
//
// Document: blocks, lines.
// Flight state: held, holds, opening.
// State read: patchLandedSurface.
// State written: nothing.
// Gives: historyStep, pasteHold, landAfterPaste, burstStep, lineBelowPicture.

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

// The place an undo or a redo of the document leaves the caret at: the end of
// what it brought back, or where the text it took out had been. `now` are the
// lines it wrote, `was` the ones it replaced; { row, col } counts inside
// `now`, null when it wrote none.
//
// A list's numbers are compared as one sign: an item more or less above changes
// every number below, which nobody typed. Whole lines that were taken out leave
// the caret at the end of the line above them (row -1: above `now`), where the
// Enter that made them was pressed.
const ORDINAL = /^([ \t]*(?:>[ \t]?)*)(\d{1,9})(?=[.)](?:[ \t]|$))/;
function endOfChange(now, was) {
  if (!now.length) return null;
  const plain = (all) => all.map((l) => l.replace(ORDINAL, '$1#')).join('\n');
  const text = plain(now);
  const old = plain(was);
  const c = changeEnd(text, old) || { head: text.length, end: text.length };
  let at = c.end;
  if (c.head === c.end) {
    const gone = old.length - text.length;
    let from = c.head;
    const whole = () => from === 0 || old[from - 1] === '\n';
    while (gone > 0 && !whole() && old[from - 1] === old[from + gone - 1]) from--;
    if (gone > 0 && whole()) {
      if (!from) return { row: -1, col: Infinity };
      at = from - 1;
      while (at > 0 && text[at - 1] === '\n') at--;
    }
  }
  while (at > c.head && text[at - 1] === '\n') at--;
  const before = text.slice(0, at).split('\n');
  const row = before.length - 1;
  const col = before[row].length;
  const m = ORDINAL.exec(now[row]);
  return { row, col: m && col > m[1].length ? col + m[2].length - 1 : col };
}

// Points of a selection as offsets inside a surface: the characters before the
// point, and PICTURE more for each picture that stands between the last of them and
// the point (`aa ![x](a.png)|bb` is 3 and one picture). A sum of offsets keeps to
// whole characters: Math.floor() where one is taken from another.
const PICTURE = 1 / 1024;
function partsOf(surface) {
  const w = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (n) => (n.nodeType === 3 || n.nodeName === 'IMG' ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
  const out = [];
  while (w.nextNode()) out.push(w.currentNode);
  return out;
}
const besidePicture = (img, after) => [img.parentNode, Array.prototype.indexOf.call(img.parentNode.childNodes, img) + (after ? 1 : 0)];
function offsetInSurface(surface, node, offset) {
  const r = document.createRange();
  r.selectNodeContents(surface);
  // WebKit, in a focus event: the selection can still name a place its text no longer has.
  r.setEnd(node, Math.min(offset, node.nodeType === 1 ? node.childNodes.length : node.length));
  let pictures = 0;
  if (surface.querySelector('img')) {
    partsOf(surface).forEach((n) => {
      if (!r.intersectsNode(n)) return;
      if (n.nodeType === 1) pictures++;
      else if (n === node ? offset > 0 : n.data.length) pictures = 0;
    });
  }
  return r.toString().length + pictures * PICTURE;
}
function pointInSurface(surface, offset) {
  let left = Math.floor(offset);
  let pictures = Math.round((offset - left) / PICTURE);
  let last = null;
  for (const n of partsOf(surface)) {
    if (n.nodeType === 1) {
      if (left > 0) { last = besidePicture(n, true); continue; }
      if (!pictures) return last || besidePicture(n, false);
      last = besidePicture(n, true);
      if (!--pictures) return last;
      continue;
    }
    if (left === 0 && pictures && last) return last;
    if (left < n.data.length || (left === n.data.length && !pictures)) return [n, left];
    left -= n.data.length;
    last = [n, n.data.length];
  }
  return last || [surface, 0];
}

// The place in `shown` (a surface's text as the page draws it) that stands
// where `at` does in the block's source. Whitespace is not compared: the page
// may draw it otherwise (a soft line break, the indent of a second line).
function shownPlace(shown, vis, src, at) {
  let n = 0;
  for (let i = 0; i < vis.map.length; i++) if (vis.map[i] >= 0 && vis.map[i] < at) n = i + 1;
  const text = vis.text.slice(0, n);
  let left = text.replace(/\s/g, '').length;
  let i = 0;
  for (; left > 0 && i < shown.length; i++) if (/[^\s\ufffc]/.test(shown[i])) left--;
  const lineStart = src.lastIndexOf('\n', at - 1) + 1;
  if (text && !vis.map.some((p) => p >= lineStart && p < at)) {
    while (i < shown.length && /\s/.test(shown[i])) i++; // where its line's text starts
    return i;
  }
  for (let s = /[^\S\n]*$/.exec(text)[0].length; s > 0 && shown[i] === ' '; s--) i++;
  // Past the pictures the source has between that text and the place.
  const from = n ? vis.map[n - 1] : -1;
  for (let p = (vis.pictures || []).filter((x) => x > from && x <= at).length; p > 0 && shown[i] === '\ufffc'; p--) i++;
  return i;
}

function create(page) {
  const {
    pageState, docState, flightState, findMd, contentEl, blockContentEl, blockElById, isQuoteBody, focusQuoteBody, placeCaretAtEnd,
    surfaceUnits, placeCaretAtUnit, caretPlaceIn, isFencedCodeBlock, editCodeInPlace, createTransient, selectBlock,
  } = page;

  function putCaret(surface, vis, src, at) {
    surface.focus();
    if (at < src.replace(/\s+$/, '').length) {
      placeCaretAtUnit(surface, shownPlace(surfaceUnits(surface).text, vis, src, at), false);
    } else if (isQuoteBody(surface)) focusQuoteBody(surface, true);
    else placeCaretAtEnd(surface);
  }

  // A text left with a picture alone (its words deleted, or split off by Enter)
  // is a block to select, and takes no caret: what is typed next goes on in a
  // new empty line below it. Returns whether `el` is one.
  function lineBelowPicture(el) {
    const surface = el && blockContentEl(el);
    if (!surface || surface.isContentEditable || surface.textContent.trim() || !surface.querySelector('img')) return false;
    createTransient(el, { focus: true, withGesture: true });
    return true;
  }

  // The caret at column `col` of source line `line`. A line that belongs to no
  // block is a gap: the end of the block above it. A block that takes no caret
  // or holds a picture alone gets a new empty line below it when typing is to
  // go on (`goOn`); otherwise the block that takes no caret is selected.
  async function landAt(line, col, goOn) {
    const lines = docState.lines;
    const blocks = docState.blocks;
    const holds = (b) => b.endLine >= b.startLine;
    let rec = blocks.filter((b) => holds(b) && b.startLine <= line && b.endLine >= line).pop();
    if (!rec) {
      rec = blocks.filter((b) => holds(b) && b.endLine < line).pop();
      col = Infinity;
      if (rec) line = rec.endLine;
      else { rec = blocks.find(holds); col = 0; if (rec) line = rec.startLine; }
    }
    const el = rec ? blockElById(rec.id) : null;
    if (!el) return;
    const own = lines.slice(rec.startLine - 1, rec.endLine);
    const row = line - rec.startLine;
    const before = own.slice(0, row).join('\n').length + (row ? 1 : 0);
    const at = before + Math.min(col, own[row].length);
    const src = own.join('\n');
    const kind = findMd.kindOf(rec.type, src);
    if (kind === 'table') {
      const tr = (el.querySelector('table') || { rows: [] }).rows[row < 2 ? 0 : row - 1];
      const cells = findMd.tableCells(own[row < 2 ? 0 : row]);
      const i = tr ? Math.max(0, Math.min(tr.cells.length, cells.length) - 1, 0) : 0;
      let k = 0;
      while (k < i && row !== 1 && cells[k + 1].at <= at - before) k++;
      if (tr && cells[k] && tr.cells[k].isContentEditable) {
        putCaret(tr.cells[k], findMd.visibleText(cells[k].text, 'paragraph'), cells[k].text, row === 1 ? 0 : at - before - cells[k].at);
        return;
      }
    }
    if (isFencedCodeBlock(el)) {
      const body = own.slice(1, Math.max(1, row)).join('\n').length + (row > 1 ? 1 : 0);
      const offset = row === 0 ? 0 : row === own.length - 1 ? Infinity : body + Math.min(col, own[row].length);
      if (await editCodeInPlace(el, { offset, born: true })) return;
    }
    const surface = blockContentEl(el);
    const picture = goOn && surface && !surface.textContent.trim() && surface.querySelector('img');
    if (surface && surface.isContentEditable && !picture) putCaret(surface, findMd.visibleText(src, kind, docState.lines), src, at);
    else if (goOn) createTransient(el, { focus: true, withGesture: true });
    else selectBlock(el);
  }

  // Around an undo or a redo of the document. `const land = historyStep()`
  // before it, and after its render land(op, back). Only when the caret was in
  // the text and was lost with the block it stood in: one that kept its place
  // stays there. `patchLandedSurface` is where a patch put the focus itself.
  // `was`: the caller took the caret's line away for this step.
  function historyStep(was) {
    const a = document.activeElement;
    const held = was === true || !!(a && a.isContentEditable && contentEl.contains(a));
    const landed = pageState.patchLandedSurface;
    return (op, back) => {
      const b = document.activeElement;
      const lost = b === document.body || (b === pageState.patchLandedSurface && b !== landed);
      if (!op || !held || !lost) return undefined;
      if (back && op.enterAt) return landAt(op.enterAt, 0, false);
      const at = endOfChange(back ? op.before : op.after, back ? op.after : op.before);
      return at ? landAt(op.startLine + at.row, at.col, false) : landAt(op.startLine - 0.5, 0, false);
    };
  }

  // Where the writer has gone, by hand, since some moment.
  let presses = 0;
  let keys = 0;
  let goes = 0;
  let wentTo = null;
  // A press that waits behind keys or another action (press-keep.js) went nowhere yet either.
  const waits = () => flightState.opening && (flightState.held.length > 1 || (flightState.held.length === 1 && !flightState.held[0].opens));
  document.addEventListener('mousedown', (e) => { if (!waits() && !(e.target.closest && e.target.closest('.ed-toolbar'))) presses++; }, true);
  // A key that is held for a write went nowhere yet.
  document.addEventListener('keydown', (e) => { if (!flightState.holds && !/^(Control|Shift|Alt|Meta)$/.test(e.key)) keys++; }, true);
  document.addEventListener('focusin', (e) => { goes++; wentTo = e.target; }, true);

  // Taken when a paste is made, before its upload and its render, for
  // landAfterPaste(): is the caret still the paste's to put? Not once the mouse
  // was pressed or the keys took the focus elsewhere. A focus that moved with
  // no key pressed is a redraw's own.
  function pasteHold() {
    const a = document.activeElement;
    const block = a && a.closest ? a.closest('.ed-block') : null;
    const was = { presses, keys, goes };
    return () => {
      if (presses !== was.presses) return false;
      const b = document.activeElement;
      if (b !== document.body && !contentEl.contains(b)) return false;
      if (keys === was.keys) return true;
      return b === a || (b === document.body && (goes === was.goes || !!(block && block.contains(wentTo))));
    };
  }

  // After pasted lines were drawn from `startLine` on: the end of the last one,
  // unless the writer has gone on elsewhere (`hold`, a pasteHold()).
  async function landAfterPaste(startLine, pasted, hold) {
    if (!hold()) return undefined;
    let last = pasted.length - 1;
    while (last > 0 && !pasted[last].trim()) last--;
    return landAt(startLine + last, Infinity, true);
  }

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
    historyStep, pasteHold, landAfterPaste, burstStep, lineBelowPicture,
  };
}

return { create, changeEnd, endOfChange, shownPlace, offsetInSurface, pointInSurface };
});
