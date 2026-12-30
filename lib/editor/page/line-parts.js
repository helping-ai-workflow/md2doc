'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageLineParts` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageLineParts = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What stands in a line of text and is not plain text: a subscript or a
// superscript, whose edges the caret cannot tell apart, and what code cannot
// hold (a picture, a formula, a footnote mark).
//
// State read: nothing.
// State written: nothing.
// Gives: wireScriptEdges, codeAroundParts.
function create(page) {
  const {} = page;

  const SCRIPTS = 'sub, sup:not(.fn)';
  const surfaceOf = (n) => { const e = n && n.nodeType === 3 ? n.parentElement : n; return e && e.closest ? e.closest('.ed-wys-cell, .ed-wys-armed') : null; };
  const scriptOf = (n, surface) => {
    const e = n && n.nodeType === 3 ? n.parentElement : n;
    const s = e && e.closest ? e.closest(SCRIPTS) : null;
    return s && surface.contains(s) ? s : null;
  };

  // Both engines put a caret at the edge of x² inside the ², so after a formula
  // written that way everything typed was raised too, with no way out. What is
  // typed at an edge goes beside it, unless the last key already wrote or deleted
  // in there (the exponent is being typed). It is moved after the engine put it
  // there: WebKit ignores a selection moved in beforeinput, and an open
  // composition breaks when the DOM under it is rewritten.
  let staysIn = null;    // the script the last input changed
  let edge = null;       // { el, atEnd, text } the next input was made at
  let before = null;     // [element, its text] of every script in the surface, before the input
  let lastGone = null;   // the script the last input took away whole
  let emptied = null;    // the same, when the input was a deletion of that script's text and no other
  let textBefore = '';
  function lookBefore(surface) {
    before = Array.from(surface.querySelectorAll(SCRIPTS), (el) => [el, el.textContent]);
    textBefore = surface.textContent;
    edge = null;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.isCollapsed) return;
    // Right behind one, as a paste leaves it, the engine types into it all the same.
    const prev = sel.focusNode.nodeType === 1 ? sel.focusNode.childNodes[sel.focusOffset - 1] : null;
    const el = scriptOf(sel.focusNode, surface) || (prev && prev.nodeType === 1 && prev.matches(SCRIPTS) ? prev : null);
    if (!el || el === staysIn) return;
    const part = (atEnd) => {
      const r = document.createRange();
      r.selectNodeContents(el);
      if (atEnd) r.setStart(sel.focusNode, sel.focusOffset); else r.setEnd(sel.focusNode, sel.focusOffset);
      return r.toString();
    };
    const atEnd = part(true) === '';
    if (atEnd || part(false) === '') edge = { el, atEnd, text: el.textContent };
  }
  function lookAfter(surface, isText, input) {
    const at = edge;
    const again = emptied;
    edge = null;
    emptied = null;
    if (again && isText && input && typeAgain(again, surface, input.data)) { before = null; lastGone = null; return; }
    if (at && isText && at.el.isConnected && moveOut(at)) { before = null; staysIn = null; return; }
    const sel = window.getSelection();
    const el = sel.rangeCount ? scriptOf(sel.focusNode, surface) : null;
    const was = before && el ? before.find((x) => x[0] === el) : null;
    // All of it deleted and typed anew: the engine makes a new element, which is
    // written as the one before it was.
    const left = (before || []).find((x) => !surface.contains(x[0]));
    const gone = left ? left[0] : lastGone;
    if (before && el && !was && gone && gone.nodeName === el.nodeName && gone.hasAttribute('data-md2doc-mark')) {
      el.setAttribute('data-md2doc-mark', gone.getAttribute('data-md2doc-mark'));
    }
    lastGone = left ? left[0] : null;
    if (left && input && /^delete/.test(input.inputType) && surface.textContent.length === textBefore.length - left[1].length) emptied = left[0];
    staysIn = el && before && (!was || was[1] !== el.textContent) ? el : null;
    before = null;
  }
  // Chromium goes on typing in the exponent whose last character was deleted; WebKit
  // puts the next one on the line. It goes back into one like the one that went.
  function typeAgain(gone, surface, data) {
    const sel = window.getSelection();
    const t = sel.focusNode;
    if (!data || !sel.isCollapsed || !t || t.nodeType !== 3 || scriptOf(t, surface)) return false;
    const start = sel.focusOffset - data.length;
    if (start < 0 || t.data.slice(start, sel.focusOffset) !== data) return false;
    const range = document.createRange();
    range.setStart(t, start);
    range.setEnd(t, sel.focusOffset);
    const el = gone.cloneNode(false);
    range.surroundContents(el);
    sel.collapse(el.firstChild, data.length);
    staysIn = el;
    return true;
  }
  function moveOut(at) {
    const el = at.el;
    const now = el.textContent;
    const n = now.length - at.text.length;
    if (n <= 0 || (at.atEnd ? now.slice(0, at.text.length) : now.slice(n)) !== at.text) return false;
    const sel = window.getSelection();
    const typed = document.createRange();
    typed.selectNodeContents(el);
    let left = at.atEnd ? at.text.length : n;
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let t = walk.nextNode(); t; t = walk.nextNode()) {
      if (left > t.data.length) { left -= t.data.length; continue; }
      if (at.atEnd) typed.setStart(t, left); else typed.setEnd(t, left);
      break;
    }
    const text = typed.toString();
    typed.deleteContents();
    let beside = at.atEnd ? el.nextSibling : el.previousSibling;
    if (!beside || beside.nodeType !== 3) {
      beside = document.createTextNode('');
      el.parentNode.insertBefore(beside, at.atEnd ? el.nextSibling : el);
    }
    const from = at.atEnd ? 0 : beside.data.length;
    beside.insertData(from, text);
    sel.collapse(beside, from + text.length);
    return true;
  }
  function wireScriptEdges() {
    document.addEventListener('beforeinput', (e) => {
      const surface = surfaceOf(e.target);
      if (surface && !e.isComposing) lookBefore(surface);
    }, true);
    document.addEventListener('compositionstart', (e) => {
      const surface = surfaceOf(e.target);
      if (surface) lookBefore(surface);
    }, true);
    document.addEventListener('input', (e) => {
      const surface = surfaceOf(e.target);
      if (surface && !e.isComposing) lookAfter(surface, e.inputType === 'insertText', e);
    }, true);
    document.addEventListener('compositionend', (e) => {
      const surface = surfaceOf(e.target);
      if (surface) setTimeout(() => { if (surface.isConnected) lookAfter(surface, true); }, 0);
    }, true);
    document.addEventListener('mousedown', () => { staysIn = null; emptied = null; }, true);
    document.addEventListener('keydown', (e) => { if (/^(?:Arrow|Home|End|Page|Enter|Tab|Escape)/.test(e.key)) { staysIn = null; emptied = null; } }, true);
  }

  // Code holds text only, and a picture put into it was gone from the file: the
  // code goes around the words on both sides of it. Returns the first and the last piece.
  function codeAroundParts(code) {
    const parts = Array.from(code.querySelectorAll('img, .ed-math, sup.fn'));
    if (!parts.length) return [code, code];
    const pieces = [];
    let rest = code;
    const keep = (el) => {
      if (/\S/.test(el.textContent)) { pieces.push(el); return; }
      while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
      el.remove();
    };
    parts.forEach((part) => {
      const r = document.createRange();
      r.setStartBefore(rest);
      r.setEndBefore(part);
      const head = r.extractContents();
      const first = head.firstChild;
      rest.parentNode.insertBefore(head, rest);
      keep(first);
      rest.parentNode.insertBefore(part, rest);
    });
    keep(rest);
    const ends = pieces.length ? pieces : parts;
    return [ends[0], ends[ends.length - 1]];
  }

  return {
    wireScriptEdges, codeAroundParts,
  };
}

return { create };

});
