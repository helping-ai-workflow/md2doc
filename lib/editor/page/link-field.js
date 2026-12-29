'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageLinkField` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageLinkField = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The field a link's address is typed in, over the selection toolbar: the link button,
// Ctrl+K, and an address pasted over a selection.
//
// State read: currentBurst, switching, selToolbarEditEl.
// State written: nothing.
// Gives: linkFieldOpen, followLinkField, closeLinkField, setOrRemoveLinkHref, applyLinkToggle,
//   openLinkFieldOnLink, linkShortcutKeydown, pasteUrlAsLink, linkFieldState.
function create(page) {
  const {
    pageState, inlineMd, icons, switchAwayFrom, flightActive, closeSlashMenu, ensureBurst,
    snapBurstIfActive, cellRangeBurst, toolbarTopInset, closestMarkAncestor, wholeSelectionMark,
    unwrapElement, extractRangeInto, trimRangeToText, overlappingMarks, extendRangeOverMarks,
    reselectAndReposition, wrapRefusedInCode, selToolbar, hideSelToolbar, positionSelToolbar,
    hideLinkCard, hasFormattableSelection, updateToolbar,
  } = page;

  // ── v3.15.0 T5: the in-place URL field ──────────────────────────────────
  // The link button and Ctrl/Cmd+K no longer ask through a native dialog: a
  // fixed `.ed-linkbar` (link icon, one input, 「套用」) is laid over the
  // selection toolbar, which is hidden while it is up. It is a separate
  // element, not a seventh `.ed-seltb-btn`: the toolbar's children are pinned
  // (six icon buttons), and a field inside it would be hidden by its own
  // hideSelToolbar().
  //
  // The input is the only new element that takes focus. Moving focus into it
  // is not "the user left the surface": the document focusout handler exempts
  // a relatedTarget inside `.ed-linkbar`, so the open burst stays open and no
  // render happens. The selection the field acts on is kept as a Range clone
  // (the input's own caret replaces the document selection while it has
  // focus); Esc and a scroll put it back, Enter / 套用 apply it.
  let linkFieldState = null;   // { el, input, root, range, existing }

  function linkFieldOpen() { return !!linkFieldState; }

  function buildLinkField() {
    const el = document.createElement('div');
    el.className = 'ed-linkbar';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', '連結網址');
    const ico = document.createElement('span');
    ico.className = 'ed-linkbar-icon';
    ico.setAttribute('aria-hidden', 'true');
    ico.innerHTML = icons.svg('link', 16);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ed-linkbar-input';
    input.placeholder = '貼上或輸入網址';
    input.setAttribute('aria-label', '連結網址');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    const apply = document.createElement('button');
    apply.type = 'button';
    apply.className = 'ed-linkbar-apply';
    apply.textContent = '套用';
    // A press on the bar never moves focus off the input (or, for the button,
    // onto itself): the input is the one thing in here that takes focus.
    el.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
    apply.addEventListener('click', (e) => { e.stopPropagation(); commitLinkField(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        commitLinkField();
      }
    });
    input.addEventListener('focusout', (e) => {
      const f = linkFieldState;
      if (!f || f.input !== input) return;
      if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.ed-linkbar')) return;
      // v3.15.0 B3 fix (R72): focus going back into the burst's own surface
      // (a click in the same paragraph or table) only takes the field down.
      // The burst stays open, nothing renders, and the click puts the caret.
      const be = pageState.currentBurst && pageState.currentBurst.editEl;
      if (e.relatedTarget && ((be && be.contains(e.relatedTarget)) || f.root.contains(e.relatedTarget))) {
        closeLinkField({ restore: false });
        return;
      }
      // Focus went somewhere else (a click on another block, the page margin):
      // the field closes and the burst it was holding open ends the way a
      // blur away from the surface always did.
      closeLinkField({ restore: false });
      switchAwayFrom();
    });
    el.appendChild(ico);
    el.appendChild(input);
    el.appendChild(apply);
    return el;
  }

  // Opens the field over the selection toolbar's place. `range` is the
  // selection to link (inside `root`); `existing` is the <a> that wholly holds
  // it, when it does (the field is then pre-filled with its href).
  function openLinkField(opts) {
    closeLinkField({ restore: false });
    closeSlashMenu();
    hideLinkCard();
    const root = opts.root;
    const range = opts.range.cloneRange();
    // Where the toolbar is: its own rect when it is up, else where it would go.
    if (!selToolbar.parentNode) positionSelToolbar(range);
    const tb = selToolbar.parentNode ? selToolbar.getBoundingClientRect() : range.getBoundingClientRect();
    const top = tb.top, left = tb.left;
    hideSelToolbar();
    const el = buildLinkField();
    const input = el.querySelector('input');
    input.value = opts.prefill || '';
    document.body.appendChild(el);
    const margin = 4;
    const w = el.getBoundingClientRect().width;
    el.style.top = Math.max(margin, top) + 'px';
    el.style.left = Math.max(margin, Math.min(left, window.innerWidth - w - margin)) + 'px';
    // v3.17.0 T10 (M-c): where the field sits relative to the selection, so a
    // page scroll can carry it along (followLinkField).
    const sr = range.getBoundingClientRect();
    const fr = el.getBoundingClientRect();
    linkFieldState = { el, input, root, range, existing: opts.existing || null,
      dy: fr.top - sr.bottom, dx: fr.left - sr.left };
    input.focus({ preventScroll: true });
    if (input.value) input.select();
  }

  // v3.17.0 T10 (M-c, was R24): a scroll moves the field with its selection
  // and keeps its typed text; it closes (back to the toolbar) only when the
  // selection has left the viewport.
  function followLinkField() {
    const f = linkFieldState;
    if (!f) return;
    if (!f.root.isConnected) { closeLinkField({ restore: false }); return; }
    const r = f.range.getBoundingClientRect();
    if (r.bottom <= toolbarTopInset() || r.top >= window.innerHeight ||
        r.right <= 0 || r.left >= window.innerWidth) {
      closeLinkField({ restore: true });
      return;
    }
    // v3.17.3 C6: below the selection it can pass the viewport's bottom edge;
    // keep it inside, with openLinkField()'s margin.
    const fieldH = f.el.getBoundingClientRect().height;
    f.el.style.top = Math.round(Math.min(r.bottom + f.dy, window.innerHeight - fieldH - 4)) + 'px';
    f.el.style.left = Math.round(r.left + f.dx) + 'px';
  }

  // Takes the field down. `restore` puts the focus and the selection back on
  // the surface and shows the selection toolbar again (Esc, a scroll).
  function closeLinkField(opts) {
    const f = linkFieldState;
    if (!f) return;
    linkFieldState = null;
    if (f.el.parentNode) f.el.parentNode.removeChild(f.el);
    if (opts && opts.restore && f.root.isConnected) {
      f.root.focus({ preventScroll: true });
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(f.range);
      positionSelToolbar(f.range);
      updateToolbar();
    }
  }

  function commitLinkField() {
    const f = linkFieldState;
    if (!f) return;
    const href = inlineMd.normalizeHref(f.input.value);
    closeLinkField({ restore: true });
    if (!f.root.isConnected || pageState.selToolbarEditEl !== f.root) return;
    if (f.existing) {
      if (!f.existing.isConnected) return;
      if (href !== (f.existing.getAttribute('href') || '')) {
        setOrRemoveLinkHref(f.root, f.existing, href, f.range);
      }
      return;
    }
    if (href === '') return;
    wrapSelectionInLink(f.root, f.range, href);
  }

  // The new-link path: wraps `range` in <a href>. False when the range is
  // only whitespace (nothing to link).
  function wrapSelectionInLink(root, range, href) {
    if (!trimRangeToText(range)) return false;
    snapBurstIfActive(root, 'mark-pre');
    const el = document.createElement('a');
    el.setAttribute('href', href);
    extractRangeInto(range, el, root);
    const r = document.createRange();
    r.selectNodeContents(el);
    reselectAndReposition(r);
    snapBurstIfActive(root, 'mark');
    return true;
  }

  // Edits an existing link: a new href, or (empty) the link taken off with its
  // text kept.
  function setOrRemoveLinkHref(root, a, href, range) {
    snapBurstIfActive(root, 'mark-pre');
    if (href === '') {
      reselectAndReposition(unwrapElement(a));
    } else {
      a.setAttribute('href', href);
      reselectAndReposition(range);
    }
    snapBurstIfActive(root, 'mark');
  }

  // The link button (both toolbars) and Ctrl/Cmd+K with a selection. A
  // selection that only PARTLY overlaps a link takes that link off in place
  // (no field, as before); a selection inside one link opens the field with
  // its href; anything else opens it empty. A whitespace-only selection
  // refuses.
  function applyLinkToggle() {
    if (cellRangeBurst()) return;
    const root = pageState.selToolbarEditEl;
    if (!root) return;
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    if (range.collapsed) return;
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return;

    const whole = wholeSelectionMark(range, 'A', root);
    if (whole) {
      openLinkField({ root, range, existing: whole, prefill: whole.getAttribute('href') || '' });
      return;
    }
    const overlapping = overlappingMarks(range, 'A', root);
    if (overlapping.length > 0) {
      snapBurstIfActive(root, 'mark-pre');
      const extended = extendRangeOverMarks(range, overlapping);
      overlappingMarks(extended, 'A', root).forEach((m) => unwrapElement(m));
      reselectAndReposition(extended);
      snapBurstIfActive(root, 'mark');
      return;
    }
    // An all-whitespace range trims to nothing: bail before the field opens,
    // or accepting it would wrap a bare space in an <a>.
    if (!trimRangeToText(range)) return;
    if (wrapRefusedInCode(range, 'A', root)) return;   // v3.17.8 D2
    openLinkField({ root, range, existing: null, prefill: '' });
  }

  // Selects the whole text of link `a` and opens the field on its href.
  function openLinkFieldOnLink(root, a) {
    const r = document.createRange();
    r.selectNodeContents(a);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    openLinkField({ root, range: r, existing: a, prefill: a.getAttribute('href') || '' });
  }

  // Ctrl/Cmd+K, from the document keydown. Returns true when the key was
  // taken. With a selection it opens the field; with a caret inside a link it
  // selects that link's text and opens the field on its href; elsewhere it
  // does nothing.
  function linkShortcutKeydown(e) {
    if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || (e.key !== 'k' && e.key !== 'K')) return false;
    const t = e.target && e.target.closest ? e.target.closest('.ed-wys-cell, .ed-wys-armed') : null;
    if (!t) return false;
    e.preventDefault();
    if (e.isComposing || pageState.switching || flightActive() || cellRangeBurst()) return true;
    if (pageState.selToolbarEditEl !== t) ensureBurst(t);
    const root = pageState.selToolbarEditEl;
    if (!root || (root !== t && !root.contains(t) && !t.contains(root))) return true;
    const sel = window.getSelection();
    if (!sel.rangeCount) return true;
    const range = sel.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return true;
    if (range.collapsed) {
      const a = closestMarkAncestor(range.startContainer, 'A', root);
      if (!a) return true;
      openLinkFieldOnLink(root, a);
      return true;
    }
    applyLinkToggle();
    return true;
  }

  // A pasted URL over a selection becomes a link (D16). True when it took the
  // paste. Not for Ctrl+Shift+V (`plainOnly`), a collapsed caret, a selection
  // that only partly overlaps a link, or text that is more than one URL.
  function pasteUrlAsLink(editEl, dt, plainOnly) {
    if (plainOnly || !dt) return false;
    const root = pageState.selToolbarEditEl;
    if (!root || (root !== editEl && !root.contains(editEl) && !editEl.contains(root))) return false;
    const url = dt.getData('text/plain');
    if (!inlineMd.isPastedUrl(url)) return false;
    const sel = window.getSelection();
    if (!hasFormattableSelection(sel)) return false;
    const range = sel.getRangeAt(0);
    if (cellRangeBurst()) return false;
    const href = inlineMd.normalizeHref(url);
    const whole = wholeSelectionMark(range, 'A', root);
    if (whole) { setOrRemoveLinkHref(root, whole, href, range); return true; }
    if (overlappingMarks(range, 'A', root).length > 0) return false;
    return wrapSelectionInLink(root, range, href);
  }

  return {
    linkFieldOpen, followLinkField, closeLinkField, setOrRemoveLinkHref, applyLinkToggle,
    openLinkFieldOnLink, linkShortcutKeydown, pasteUrlAsLink,
    get linkFieldState() { return linkFieldState; },
  };
}

return { create };

});
