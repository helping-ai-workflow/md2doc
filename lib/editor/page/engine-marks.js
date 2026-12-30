'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageEngineMarks` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageEngineMarks = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What the browser wraps typed text in on its own, taken off again: a weight in
// a bold surface, and the look of the words a selection started in.
//
// State read: nothing.
// State written: nothing.
// Gives: settleEngineMarks, settledCopy, boldInBoldSurface.
function create(page) {
  const { applyMarkToggle } = page;

  // ── v3.18.3 K31 (R1): the engine's "un-bold" in a bold surface ──────────
  // In a heading or a header cell the text is already bold, so the engine's
  // Ctrl+B with a collapsed caret marks the next typed text
  // `<span style="font-weight: normal;">` (both engines), which Markdown has no
  // spelling for. Notion toggles the bold mark there, so the span becomes one.
  // Which way is decided where Ctrl+B was pressed (`weightIntent`, recorded by
  // the formatBold listener): with the caret inside a STRONG / B it switched
  // the mark off (plain text; the engine has already split the mark around
  // it), anywhere else on (a STRONG) — right before a bold run too (final
  // review I2). A span with no recorded press (an undo brought it back) falls
  // back to its place: inside or right after a STRONG / B is off. Inside code
  // it is always plain (a mark never goes into code, v3.17.8 D2). Run after
  // each input there and before the burst serializes. The caret stays on the
  // same text nodes.
  const weightIntent = new WeakMap();   // surface -> true (on) / false (off)
  function boldSurface(surface) {
    return !!surface && Number(window.getComputedStyle(surface).fontWeight) >= 600;
  }
  function isEngineWeightSpan(n) {
    return n.nodeType === 1 && n.nodeName === 'SPAN' && n.attributes.length === 1 &&
      /^\s*font-weight:\s*(?:normal|400)\s*;?\s*$/i.test(n.getAttribute('style') || '');
  }
  // Typed over a selection that starts in `code`, the engine gives the new words
  // that code's look: <font color face><span style="font-size: …">. The words are
  // the writer's, the look is not: nothing Markdown can write.
  function isEngineLook(n) {
    if (n.closest('[contenteditable="false"], .ed-math')) return false; // a formula's own spans
    return n.nodeName === 'FONT' ? Array.from(n.attributes).every((a) => /^(?:color|face|size|style)$/.test(a.name))
      : n.nodeName === 'SPAN' && n.attributes.length === 1 && n.hasAttribute('style');
  }
  function isBoldEl(n) {
    return !!n && n.nodeType === 1 && (n.nodeName === 'STRONG' || n.nodeName === 'B');
  }
  function insideBold(node, surface) {
    for (let p = node; p && p !== surface; p = p.parentNode) if (isBoldEl(p)) return true;
    return false;
  }
  function weightSpanIsBold(span, surface, live) {
    if (span.closest('code') && surface.contains(span.closest('code'))) return false;
    if (insideBold(span.parentNode, surface)) return false;
    const intent = weightIntent.get(live);
    if (intent !== undefined) return intent;
    let prev = span.previousSibling;
    while (prev && prev.nodeType === 3 && prev.data === '') prev = prev.previousSibling;
    return !isBoldEl(prev);
  }
  // A quote emptied by one Backspace over a link loses its paragraph too, and what is
  // typed next stands in the quote with none around it: it gets one, caret and all.
  const LOOSE = /^(?:#text|A|B|BR|CODE|DEL|EM|FONT|I|IMG|MARK|S|SPAN|STRONG|SUB|SUP)$/;
  function isLoose(n) {
    return LOOSE.test(n.nodeName) && !(n.nodeType === 1 && (n.hasAttribute('data-ed-fence') || (n.contentEditable === 'false' && !n.matches('.ed-math, .fn'))));
  }
  function paragraphsInQuote(body, isCopy) {
    const sel = window.getSelection();
    const ends = sel.rangeCount && !isCopy ? [[sel.anchorNode, sel.anchorOffset], [sel.focusNode, sel.focusOffset]] : [];
    let p = null;
    let moved = false;
    Array.from(body.childNodes).forEach((n) => {
      const loose = isLoose(n);
      if (!loose || (!p && n.nodeType === 3 && !n.data.trim())) { p = null; return; }
      if (!p) { p = document.createElement('p'); body.insertBefore(p, n); }
      ends.forEach((end) => { if (end[0] === body) { end[0] = p; end[1] = 0; } });
      p.appendChild(n);
      moved = true;
    });
    if (moved && ends.length && ends[0][0].isConnected && ends[1][0].isConnected) sel.setBaseAndExtent(ends[0][0], ends[0][1], ends[1][0], ends[1][1]);
  }
  // The same on a copy: the page, its selection and the recorded press are left alone (an
  // open composition breaks when the DOM under it is rewritten). A copy has no style of its
  // own, so what is bold is asked of the surface it is of.
  function settledCopy(root) {
    const quoteBody = root.classList.contains('ed-quote-body') && Array.from(root.childNodes).some((n) => isLoose(n) && (n.nodeType !== 3 || n.data.trim()));
    if (!quoteBody && !Array.prototype.some.call(root.querySelectorAll('span[style], font'), isEngineLook)) return root;
    const copy = root.cloneNode(true);
    settleEngineMarks(copy, root);
    return copy;
  }
  const surfacesIn = (root) => [root].concat(Array.from(root.querySelectorAll('.ed-wys-armed, .ed-wys-cell')));
  function settleEngineMarks(root, copied) {
    if (!root || !root.querySelectorAll) return;
    if (root.classList.contains('ed-quote-body')) paragraphsInQuote(root, !!copied);
    const own = copied ? surfacesIn(root) : null;
    const originals = copied ? surfacesIn(copied) : null;
    const spans = Array.prototype.filter.call(root.querySelectorAll('span[style], font'), isEngineLook);
    if (!spans.length) return;
    const sel = window.getSelection();
    const ends = sel && sel.rangeCount && root.contains(sel.anchorNode)
      ? [[sel.anchorNode, sel.anchorOffset], [sel.focusNode, sel.focusOffset]] : null;
    const used = new Set();
    spans.forEach((span) => {
      const surface = span.closest('.ed-wys-armed, .ed-wys-cell');
      if (!surface) return;
      const live = copied ? originals[own.indexOf(surface)] : surface;
      const weighs = isEngineWeightSpan(span) && boldSurface(live);
      const parent = span.parentNode;
      const strong = weighs && weightSpanIsBold(span, surface, live) ? document.createElement('strong') : null;
      const at = Array.prototype.indexOf.call(parent.childNodes, span);
      const count = span.childNodes.length;
      if (strong) parent.insertBefore(strong, span);
      while (span.firstChild) {
        if (strong) strong.appendChild(span.firstChild);
        else parent.insertBefore(span.firstChild, span);
      }
      parent.removeChild(span);
      if (weighs && !copied) used.add(surface);
      if (ends) ends.forEach((end) => {
        if (end[0] === span) {
          end[0] = strong || parent;
          end[1] = strong ? end[1] : at + Math.min(end[1], count);
        } else if (end[0] === parent && !strong && end[1] > at) {
          end[1] += count - 1;   // the span's place now holds its `count` children
        }
      });
    });
    // a press is read once: a span an undo brings back later goes by its place
    used.forEach((surface) => weightIntent.delete(surface));
    if (ends && ends[0][0].isConnected && ends[1][0].isConnected) {
      sel.setBaseAndExtent(ends[0][0], ends[0][1], ends[1][0], ends[1][1]);
    }
  }

  // v3.18.3 K31 (R1): Ctrl+B over a selection in a surface whose text is
  // already bold (a heading, a header cell) is the editor's own toggle, as the
  // toolbar's B is: the engine would "un-bold" it with a
  // `<span style="font-weight: normal;">` the serializer cannot write (the
  // whole edit was dropped with 「含不支援的格式」, both engines, measured on
  // a27663f). With a collapsed caret the engine runs and its span is read
  // afterwards (settleEngineMarks()). Registered after the ensureBurst()
  // listener above, so the burst exists for applyMarkToggle()'s snaps.
  // v3.18.4 K33: also a held Ctrl+B's replay (replayFlightEntry()), whose
  // execCommand raises no beforeinput. True when it took the press.
  function boldInBoldSurface(surface) {
    const sel = window.getSelection();
    if (!surface || !boldSurface(surface) || !sel || !sel.rangeCount) return false;
    if (sel.isCollapsed) {
      // which way the engine's span means (settleEngineMarks()): the
      // caret inside a bold run switches it off, anywhere else on
      weightIntent.set(surface, !insideBold(sel.getRangeAt(0).startContainer, surface));
      return false;
    }
    applyMarkToggle('STRONG', surface);
    return true;
  }
  document.addEventListener('beforeinput', (e) => {
    if (e.inputType !== 'formatBold' || e.defaultPrevented) return;
    const surface = e.target && e.target.closest ? e.target.closest('.ed-wys-armed, .ed-wys-cell') : null;
    if (boldInBoldSurface(surface)) e.preventDefault();
  }, true);
  // v3.18.3 K31: after any input there (not mid-composition: rewriting the DOM
  // under an open composition breaks it; compositionend does it instead).
  document.addEventListener('input', (e) => {
    if (e.isComposing || !e.target || !e.target.closest) return;
    settleEngineMarks(e.target.closest('.ed-wys-armed, .ed-wys-cell'));
  }, true);
  document.addEventListener('compositionend', (e) => {
    const surface = e.target && e.target.closest ? e.target.closest('.ed-wys-armed, .ed-wys-cell') : null;
    if (surface) setTimeout(() => settleEngineMarks(surface), 0);
  }, true);

  return {
    settleEngineMarks, settledCopy, boldInBoldSurface,
  };
}

return { create };

});
