'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageTypedMarks` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageTypedMarks = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Inline Markdown while typing: `**x**`, `*x*`, `~~x~~`, `` `x` ``, `[text](url)` and `![text](path)` become the
// formatting (or the picture) as the closing character is typed; and Ctrl+E. Which characters qualify is the pure
// inline-md.js typedInlineMark().
//
// State read: currentBurst, switching, selToolbarEditEl.
// State written: nothing.
// Gives: markElement, wireInlineShortcuts, inlineCodeShortcutKeydown.
function create(page) {
  const {
    pageState, inlineMd, flightActive, ensureBurst, snapBurstIfActive, cellRangeBurst,
    closestMarkAncestor, applyMarkToggle, pasteMd,
  } = page;

  // The element a typed or pasted construct becomes; null for a picture no page may load.
  function markElement(m) {
    const el = document.createElement(m.tag.toLowerCase());
    if (m.tag !== 'IMG') {
      if (m.tag === 'A') el.setAttribute('href', m.href);
      el.textContent = m.text;
      return el;
    }
    const md = '![' + m.text + '](' + m.href + ')';
    if (!pasteMd || !pasteMd.isOnePicture(md) || !pasteMd.safeSrc(m.href)) return null;
    el.setAttribute('alt', m.text);
    el.setAttribute('data-md2doc-img', md); // its own Markdown; the next render draws the file
    if (/^(?:https?|data):/i.test(m.href)) el.setAttribute('src', m.href);
    return el;
  }

  // ── v3.24.0: inline Markdown while typing ───────────────────────────────
  //
  // Typing the character that closes `**x**`, `*x*`, `~~x~~`, `` `x` `` or
  // `[text](url)` swaps those characters for the formatting the toolbar's
  // buttons make (a STRONG / EM / DEL / CODE / A element), as a word
  // processor's autoformat does. Which characters qualify is
  // inline-md.js's typedInlineMark(), a pure function; this is the DOM half.
  // The construct must lie in the one text node the caret is in, and never
  // inside a code span (or, for a link, inside a link).
  // It is two snapshots of the burst's history, as a toolbar mark is: ONE
  // Ctrl+Z gives the literal text back, saved escaped. Not in an IME composition,
  // not while a commit is in flight, and only in a surface whose burst is open.
  function wireInlineShortcuts() {
    document.addEventListener('input', (e) => {
      if (e.inputType !== 'insertText' || e.isComposing || flightActive() || pageState.switching || !inlineMd ||
          !inlineMd.typedInlineMark) return;
      const d = e.data;
      if (d !== '*' && d !== '~' && d !== '\x60' && d !== ')') return;
      const surface = e.target && e.target.closest ? e.target.closest('.ed-wys-cell, .ed-wys-armed') : null;
      if (!surface || !pageState.currentBurst ||
          !(pageState.currentBurst.editEl === surface || pageState.currentBurst.editEl.contains(surface))) return;
      const sel = window.getSelection();
      if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
      const node = sel.anchorNode;
      const offset = sel.anchorOffset;
      if (!node || node.nodeType !== 3 || !surface.contains(node)) return;
      if (closestMarkAncestor(node, 'CODE', surface)) return;
      const m = inlineMd.typedInlineMark(node.data.slice(0, offset), node.data.slice(offset) || (node.nextSibling || {}).textContent);
      if (!m || (m.tag === 'A' && closestMarkAncestor(node, 'A', surface))) return;
      const el = markElement(m);
      if (!el) return;
      pageState.currentBurst.history.flushTyping();
      snapBurstIfActive(surface, 'inline-md-pre');
      const r = document.createRange();
      r.setStart(node, m.start);
      r.setEnd(node, offset);
      r.deleteContents();
      r.insertNode(el);
      let tail = el.nextSibling;
      if (!tail || tail.nodeType !== 3) {
        tail = document.createTextNode('');
        el.parentNode.insertBefore(tail, el.nextSibling);
      }
      const caret = document.createRange();
      caret.setStart(tail, 0);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
      snapBurstIfActive(surface, 'inline-md');
      if (m.tag !== 'IMG') inlineMarkExit = { el, text: m.text, stars: m.tag === 'EM' ? '*' : '' };
    });
    // Both engines put a caret at the edge of an inline element INSIDE it, so the
    // first character after the swap lands in the new mark and is moved behind
    // it (WebKit ignores a selection moved in beforeinput); capture phase, so the
    // burst's history sees it moved. A composition is moved at its end.
    document.addEventListener('keydown', (e) => {
      if (inlineMarkExit && e.key && e.key.length !== 1 && e.key !== 'Shift' && e.key !== 'Process' &&
          e.key !== 'Unidentified' && e.key !== 'Dead') inlineMarkExit = null;
    }, true);
    document.addEventListener('mousedown', () => { inlineMarkExit = null; }, true);
    document.addEventListener('input', (e) => {
      if (e.isComposing) return;
      if (!inlineMarkExit) return;
      const exit = inlineMarkExit;
      inlineMarkExit = null;
      if (e.inputType !== 'insertText') return;
      moveTypedOutOfMark(exit);
      if (exit.stars && exit.el.isConnected && inlineMd.gluesToStar(e.data)) starsAsTyped(exit);
    }, true);
    document.addEventListener('compositionend', () => {
      const exit = inlineMarkExit;
      inlineMarkExit = null;
      if (exit) setTimeout(() => moveTypedOutOfMark(exit), 0);
    }, true);
  }
  let inlineMarkExit = null;   // { el, text }: the mark the last swap made, until the next input
  // A letter or a digit typed right after a `*x*`: it was no mark (`*a*b`).
  function starsAsTyped(exit) {
    const tail = exit.el.nextSibling;
    if (!tail || tail.nodeType !== 3) return;
    const sel = window.getSelection();
    const at = sel.anchorNode === tail ? sel.anchorOffset : tail.data.length;
    const text = exit.stars + exit.text + exit.stars;
    tail.insertData(0, text);
    exit.el.remove();
    sel.collapse(tail, text.length + at);
  }
  function moveTypedOutOfMark(exit) {
    const el = exit.el;
    if (!el.isConnected) return;
    const now = el.textContent;
    if (now.length <= exit.text.length || now.slice(0, exit.text.length) !== exit.text) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const r = sel.getRangeAt(0);
    if (!el.contains(r.startContainer)) return;
    const rest = document.createRange();
    rest.setStart(r.startContainer, r.startOffset);
    rest.setEnd(el, el.childNodes.length);
    if (rest.toString() !== '') return;
    const typed = now.slice(exit.text.length);
    el.textContent = exit.text;
    let tail = el.nextSibling;
    if (!tail || tail.nodeType !== 3) {
      tail = document.createTextNode('');
      el.parentNode.insertBefore(tail, el.nextSibling);
    }
    tail.insertData(0, typed);
    const caret = document.createRange();
    caret.setStart(tail, typed.length);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
  }

  // Ctrl/Cmd+E: inline code over the selection, the toolbar's 行內程式碼
  // (applyMarkToggle('CODE')), from the document keydown as Ctrl+K is.
  function inlineCodeShortcutKeydown(e) {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'e' && e.key !== 'E')) return false;
    const t = e.target && e.target.closest ? e.target.closest('.ed-wys-cell, .ed-wys-armed') : null;
    if (!t) return false;
    e.preventDefault();
    if (e.isComposing || pageState.switching || flightActive()) return true;
    if (pageState.selToolbarEditEl !== t && !cellRangeBurst()) ensureBurst(t);
    applyMarkToggle('CODE');
    return true;
  }

  return {
    markElement, wireInlineShortcuts, inlineCodeShortcutKeydown,
  };
}

return { create };

});
