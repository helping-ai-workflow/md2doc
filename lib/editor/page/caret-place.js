'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaretPlace` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaretPlace = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The caret and the selection in one editable surface: where the caret stands in
// it, the caret put at its start or its end, a selection kept as offsets and put
// back, text or a line break inserted at the caret, the surface cut in two there,
// and the marks a cut leaves empty taken out. Nothing here commits. Where the caret
// goes after the page was redrawn is caret-land.js and caret-keep.js.
//
// State read: nothing.
// State written: nothing.
// Gives: selectionSnapshotIn, restoreSelection, itemParagraphOf, leavesAround, spaceForNbspAt, lastCharOf,
// firstCharOf, placeCaretAtEnd, selectSurfaceContents, placeCaretAtSurfaceStart, editSurfaceOf, collectLeftovers,
// dropEmptied, insertTextAtCaret, insertBrAtCaret, tailBrAfter, lastShownChild, carryComments, caretPlace,
// dropEmptyInlines, edgeLeaf, splitSurfaceAtCaret, halvesAtCaret.
function create(page) {
  const {
    offsetInSurface, pointInSurface,
  } = page;

  // { surface, anchor, focus } for the selection in `surface`; offsets are
  // null when the selection is not inside it.
  function selectionSnapshotIn(surface) {
    if (!surface) return null;
    const sel = window.getSelection();
    if (!sel.rangeCount || !surface.contains(sel.anchorNode) || !surface.contains(sel.focusNode)) {
      return { surface, anchor: null, focus: null };
    }
    return { surface,
      anchor: offsetInSurface(surface, sel.anchorNode, sel.anchorOffset),
      focus: offsetInSurface(surface, sel.focusNode, sel.focusOffset) };
  }
  function restoreSelection(surface, anchor, focus) {
    if (anchor === null || anchor === undefined) return;
    const a = pointInSurface(surface, anchor);
    const f = pointInSurface(surface, focus === null || focus === undefined ? anchor : focus);
    window.getSelection().setBaseAndExtent(a[0], a[1], f[0], f[1]);
  }

  // v3.18.1 K15: a LOOSE list item's text is in a <p> inside its
  // `.ed-li-text`. A caret on the surface itself, beside that <p>, is drawn
  // where the text is and native typing goes into the <p>, but what the editor
  // inserts itself (a paste, Shift+Enter's <br>) lands outside it; the list
  // serializer cannot write that, and leaving the item dropped the whole edit.
  // Measured on 6481440 (`- one\n\n- two`): type X, Ctrl+Z (or Ctrl+Y, or
  // Escape), paste — and Enter mid-item, paste. The paragraph a caret at the
  // start / end of `el` belongs in, or null when `el` holds its text itself.
  // A quote's text is in its <p>s the same way (Ctrl+Z there, then a paste: a paragraph of its own).
  function itemParagraphOf(el, atEnd) {
    if (!el || !el.classList || !(el.classList.contains('ed-li-text') || el.classList.contains('ed-quote-body'))) return null;
    const p = atEnd ? el.lastElementChild : el.firstElementChild;
    if (!p || p.tagName !== 'P') return null;
    for (let n = atEnd ? el.lastChild : el.firstChild; n !== p; n = atEnd ? n.previousSibling : n.nextSibling) {
      if (n.nodeType === 3 && /\S/.test(n.data)) return null;
    }
    return p;
  }
  // The same for a caret that got there some other way (a browser's own
  // focus(), a split), asked right before an insertion of the editor's own.
  function pullRangeIntoItemParagraph(range) {
    if (!range.collapsed) return;
    const el = range.startContainer;
    if (el.nodeType !== 1 || !(el.classList.contains('ed-li-text') || el.classList.contains('ed-quote-body'))) return;
    const before = el.childNodes[range.startOffset - 1];
    const after = el.childNodes[range.startOffset];
    if (before && before.tagName === 'P') range.setStart(before, before.childNodes.length);
    else if (after && after.tagName === 'P') range.setStart(after, 0);
    else return;
    range.collapse(true);
  }

  // v3.18.2 K18: what draws something in `surface`, in document order, either
  // side of `range`: text, <br> and other void content. A text node the range
  // starts or ends in is on both sides (its halves).
  function leavesAround(range, surface) {
    const before = [];
    const after = [];
    const w = document.createTreeWalker(surface, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) {
        if (!n.data.length) continue;
        const startsIn = n === range.startContainer;
        const endsIn = n === range.endContainer;
        if (startsIn ? range.startOffset > 0 : range.comparePoint(n, 0) < 0) before.push(n);
        if (endsIn ? range.endOffset < n.data.length : range.comparePoint(n, n.data.length) > 0) after.push(n);
        continue;
      }
      if (n.nodeName !== 'BR' && n.nodeName !== 'IMG' && n.nodeName !== 'INPUT') continue;
      const at = Array.prototype.indexOf.call(n.parentNode.childNodes, n);
      if (range.comparePoint(n.parentNode, at + 1) <= 0 && range.comparePoint(n.parentNode, at) < 0) before.push(n);
      else after.push(n);
    }
    return { before, after };
  }
  // The <br> that only holds the line the caret is on: the surface's last one,
  // with the caret on the empty last line in front of it — or behind it, where
  // an undo or a redo leaves the caret (placeCaretAtEnd()). Null when there is
  // none. The engines' own typing takes it out; a Range insert does not.
  function fillerBrAt(range, surface) {
    const isBr = (n) => !!n && n.nodeName === 'BR';
    const { before, after } = leavesAround(range, surface);
    const last = before[before.length - 1];
    if (after.length === 1 && isBr(after[0]) && (!last || isBr(last))) return after[0];
    const prev = before[before.length - 2];
    if (!after.length && isBr(last) && (!prev || isBr(prev))) return last;
    return null;
  }
  // v3.18.1 K16, v3.18.2 K18: a paste wrote that <br> after the pasted text.
  // Measured on 6481440 (Ctrl+A, Backspace, paste foo: `foo<br>`) and c51b0e4
  // (`L1<br>L2`, the last line deleted, paste foo: `L1<br>foo<br>`; after Ctrl+Z
  // and Ctrl+Y: `L1<br><br>foo`), in every kind of surface.
  function dropFillerBr(range) {
    const surface = editSurfaceOf(range.startContainer);
    if (!surface || range.toString() !== '') return;
    const br = fillerBrAt(range, surface);
    if (br) br.parentNode.removeChild(br);
  }
  // The same for Shift+Enter: its <br> goes in front of the one that holds the
  // line, which then holds the new line.
  function pullRangeBeforeFillerBr(range) {
    const surface = editSurfaceOf(range.startContainer);
    if (!surface || !range.collapsed) return;
    const br = fillerBrAt(range, surface);
    if (!br) return;
    range.setStartBefore(br);
    range.collapse(true);
  }
  // v3.18.6 K30: a caret at a link's start or end types outside the link (both
  // engines, their own typing); a paste and Shift+Enter, the editor's Range
  // inserts, went into it: `[linkfoo](u)`, `[foolink](u)`, `[link<br>](u)` — and
  // after that last one the next word lost the space after the link
  // (`[link<br>](u)fooend.`). Measured on 8e7353b, both engines, every surface.
  // A collapsed caret with nothing visible between it and that end of the link
  // is put just outside it, as typing is.
  function pullRangeOutOfLinkEdge(range) {
    const surface = editSurfaceOf(range.startContainer);
    if (!surface || !range.collapsed) return;
    const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const a = host && host.closest ? host.closest('a') : null;
    if (!a || a === surface || !surface.contains(a)) return;
    const side = (atEnd) => {
      const r = document.createRange();
      r.selectNodeContents(a);
      if (atEnd) r.setStart(range.startContainer, range.startOffset);
      else r.setEnd(range.startContainer, range.startOffset);
      return r.toString() === '' && !r.cloneContents().querySelector('br, img, input');
    };
    if (side(true)) range.setStartAfter(a);
    else if (side(false)) range.setStartBefore(a);
    else return;
    range.collapse(true);
  }
  // v3.18.2 K19: the engines type a space at the end (or the start) of a line as
  // U+00A0 and make it a space when the next character is typed beside it. An
  // insertion of the editor's own does not, and the file got the U+00A0. Asked
  // at the caret, right before the insertion: the one before the caret with
  // something visible before it, and (`after`) the one after the caret with
  // something visible after it. Measured on c51b0e4: type `x `, paste foo —
  // `x\u00a0foo`.
  function spaceForNbspAt(range, opts) {
    const surface = editSurfaceOf(range.startContainer);
    if (!surface || !range.collapsed) return;
    const { before, after } = leavesAround(range, surface);
    const drawn = (c) => !!c && !/[\s\u00a0]/.test(c);
    const prev = before[before.length - 1];
    const next = after[0];
    if (opts.before && prev && prev.nodeType === 3) {
      const inIt = prev === range.startContainer;
      const end = inIt ? range.startOffset : prev.data.length;
      const beyond = end >= 2 ? prev.data.charAt(end - 2) : lastCharOf(before[before.length - 2]);
      if (prev.data.charAt(end - 1) === '\u00a0' && drawn(beyond)) {
        prev.replaceData(end - 1, 1, ' ');
        // replaceData() moves a boundary that was right after the character.
        if (inIt) { range.setStart(prev, end); range.collapse(true); }
      }
    }
    if (opts.after && next && next.nodeType === 3) {
      const inIt = next === range.startContainer;
      const at = inIt ? range.startOffset : 0;
      const beyond = at + 1 < next.data.length ? next.data.charAt(at + 1) : firstCharOf(after[1]);
      if (next.data.charAt(at) === '\u00a0' && drawn(beyond)) next.replaceData(at, 1, ' ');
    }
  }
  // What a leaf draws at that end: a character, or an image for any other.
  function lastCharOf(leaf) {
    if (!leaf || leaf.nodeName === 'BR') return '';
    return leaf.nodeType === 3 ? leaf.data.charAt(leaf.data.length - 1) : 'x';
  }
  function firstCharOf(leaf) {
    if (!leaf || leaf.nodeName === 'BR') return '';
    return leaf.nodeType === 3 ? leaf.data.charAt(0) : 'x';
  }

  function placeCaretAtEnd(el) {
    const range = document.createRange();
    range.selectNodeContents(itemParagraphOf(el, true) || el);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // ── Task 15: the two selections Tab writes ───────────────────────────────
  //
  // Both go through setBaseAndExtent() rather than the removeAllRanges() +
  // addRange() pair placeCaretAtEnd() just above uses, because Tab now writes
  // a selection on every press and the spellings differ in what they
  // dispatch. Counted on a live cell, applying boundary values that were
  // ALREADY the ones in force: setBaseAndExtent() dispatched no
  // selectionchange, removeAllRanges() + addRange() dispatched one, and
  // selectNodeContents() followed by that pair dispatched one. The resulting
  // Range is otherwise the same: over a cell holding 'c2', both spellings of
  // "select the contents" read back start TD offset 0 to end TD offset 1
  // covering 'c2', and both spellings of each caret placement read back the
  // matching collapsed pair. On a cell emptied first, setBaseAndExtent()
  // placed a collapsed selection instead of throwing.
  //
  // The element-anchored boundary points are load-bearing beyond tidiness —
  // see `tabSelectedCellEl` in client.js, whose release condition is exactly
  // "the live selection is no longer these".
  function selectSurfaceContents(el) {
    const sel = window.getSelection();
    if (!sel) return;
    sel.setBaseAndExtent(el, 0, el, el.childNodes.length);
  }

  function placeCaretAtSurfaceStart(el) {
    const sel = window.getSelection();
    if (!sel) return;
    const host = itemParagraphOf(el, false) || el; // v3.18.1 K15
    sel.setBaseAndExtent(host, 0, host, 0);
  }

  // ── Marks a Range operation leaves behind holding nothing ────────────────
  //
  // extractContents() and deleteContents() each act on an element the range
  // only PARTIALLY contains by taking its contained part and leaving the
  // original element in place. When the boundary sits at offset 0 of that
  // element's own first child, everything it held goes and the original is
  // left holding nothing that renders. Measured, bolding a selection that
  // starts at the first character of an <em>:
  //
  //   before  `Alpha <em>ital</em> bold text here.`
  //   after   `Alpha <em></em><strong><em>ital</em> bold</strong> text here.`
  //
  // Nothing downstream drops that <em>: it still serialises to its delimiter
  // on each side. The bytes measured on disk, one gesture per line, all from
  // the same selection:
  //
  //   toolbar 粗體  `Alpha *****ital* bold** text here.`
  //   toolbar 🔗    `Alpha **[*ital* bold](https://example.com) text here.`
  //   Shift+Enter   `Alpha **<br> text here.`
  //   paste         `Alpha **PASTED text here.`
  //   Enter in a li `- Alpha **`
  //
  // Each of those re-parses with the stray asterisks as literal text and comes
  // back escaped on the next save — 「*字號前面都有 \ 跳脫」, the symptom this
  // was reported as. Journey row `escape-cycle` drives that whole cycle.
  //
  // Collecting and dropping are separate functions because the operation
  // between them differs per call site: extractContents() into a new element
  // (the mark and link paths), deleteContents() then an insert (Shift+Enter,
  // paste), and a delete plus a tail extraction (the list split, which folds
  // its delete range and its tail range into the same collection).

  const EDIT_SURFACE_SEL = '.ed-wys-armed, .ed-wys-cell';

  // The editing surface `node` sits in — a paragraph / heading / list-item
  // surface, or a table cell. This is what the walk below terminates at, and
  // the reason it names the CELL rather than the <table>: a cell left holding
  // nothing must stay a cell, and it does because the walk never reaches it.
  function editSurfaceOf(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentNode);
    return el && el.closest ? el.closest(EDIT_SURFACE_SEL) : null;
  }

  // The elements the operation could leave empty: the element ancestors of
  // `range`'s start container and of its end container, up to (not including)
  // `root`, each tagged with its element depth below `root`. Called BEFORE the
  // operation, because the Range's boundary points move the moment it runs.
  //
  // `into` lets a call site fold several ranges into the same collection; an
  // element already collected is not collected again.
  //
  // A boundary that is not inside `root` contributes nothing, and a falsy
  // `root` collects nothing at all. Without a terminator inside the editing
  // surface the walk would climb into the page chrome, and there is nothing up
  // there this function could nominate for removal. Making that true HERE rather than
  // trusting each caller is what lets the removal below dereference
  // `parentNode` unguarded.
  function collectLeftovers(range, root, into) {
    const leftovers = into || [];
    if (!root) return leftovers;
    const collect = (node) => {
      if (!node || !root.contains(node)) return;
      const chain = [];
      for (let n = node; n && n !== root; n = n.parentNode) {
        if (n.nodeType === 1) chain.push(n);
      }
      // `chain` is deepest-first, so `chain.length - i` is the element depth
      // below `root` — a value that compares correctly across chains, which a
      // plain per-chain index would not.
      chain.forEach((n, i) => {
        if (!leftovers.some((x) => x.el === n)) leftovers.push({ el: n, depth: chain.length - i });
      });
    };
    collect(range.startContainer);
    collect(range.endContainer);
    return leftovers;
  }

  // Removes the collected elements the operation left holding nothing. Call it
  // AFTER whatever the call site puts in the range's place, so an element that
  // now holds the new node is not mistaken for an empty leftover.
  //
  // "Holds nothing" is `no child ELEMENT and no text`. Every conjunct of that
  // test has a journey row that reds when that conjunct alone is removed:
  //
  //  * the text test alone would delete a mark left holding a <br> — a hard
  //    break has no text, but it is content the user typed. Journey row
  //    `keeps-br`.
  //  * the element test alone would delete a mark left holding TEXT, which is
  //    what a selection starting partway into that mark leaves behind. Journey
  //    row `keeps-text`.
  //
  // What it is NOT is a child count. A fully-taken boundary text node is not
  // removed by extractContents() or by deleteContents(); its data is replaced
  // with the remainder, so the node survives holding the empty string. Probed
  // right after the extraction on the bold row — the surviving <em> reported
  // `<em></em>`, its childNodes still holding a text node whose data was "". A child-count test
  // never fires on the very shape this exists for.
  //
  // Deepest first, so a mark left empty only by the removal of an inner one is
  // still seen as empty when its own turn comes. Journey row `nested-order`.
  //
  // `parentNode` is dereferenced unguarded: a candidate is an ancestor of a
  // boundary container and a strict descendant of `root` — collectLeftovers()
  // enforces the descendant part rather than trusting callers. A partially
  // contained ancestor is exactly what these Range methods leave in place: the
  // `before`/`after` measurement above is that, seen directly. And the
  // deepest-first order means a candidate is reached only after every candidate
  // it contains, so nothing detaches a candidate before its turn.
  function dropEmptied(leftovers) {
    leftovers.slice().sort((a, b) => b.depth - a.depth).forEach((x) => {
      if (!x.el.firstElementChild && x.el.textContent === '') x.el.parentNode.removeChild(x.el);
    });
  }

  // Paste handler support: insert plain text at the caret via Range surgery,
  // keeping the serializer's input domain closed to plain text + the inline
  // elements it itself produces (bold/italic/code/links/br) — see the brief's
  // "Paste" rule.
  //
  // Final-review Finding 1: pasted text containing a newline used to land
  // verbatim in ONE text node, so a paste into a table cell produced a text
  // node whose textContent itself contained '\n' — table-md.js's
  // serializeRow() had no reason to expect that (a cell newline was only
  // ever supposed to arrive as a real <br> node, same as Shift+Enter's
  // insertBrAtCaret() below) and emitted it raw, splitting one table row
  // into a spec-forbidden orphan cell line. Split on any newline sequence
  // and insert a real <br> element between segments — the SAME DIV/BR
  // policy walkChildren() (inline-md.js) already round-trips, so this is
  // consistent with how Shift+Enter's own <br> already behaves, not a new
  // code path. table-md.js also gained a defense-in-depth backstop for any
  // other caller that still lands a raw '\n' in a text node (see
  // escapeNewlines() there) — this is the primary fix, that's the belt.
  function insertTextAtCaret(text) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    // Same leftover as the toolbar's: a paste over a selection that starts at
    // the first character of an <em> left `Alpha **PASTED text here.` on disk.
    pullRangeIntoItemParagraph(range); // v3.18.1 K15
    pullRangeOutOfLinkEdge(range); // v3.18.6 K30
    dropFillerBr(range); // v3.18.1 K16, v3.18.2 K18
    const leftovers = collectLeftovers(range, editSurfaceOf(range.startContainer));
    range.deleteContents();
    const segments = String(text).split(/\r\n|\r|\n/);
    spaceForNbspAt(range, { // v3.18.2 K19
      before: /^\S/.test(segments[0]), after: /\S$/.test(segments[segments.length - 1]) });
    segments.forEach((seg, i) => {
      if (i > 0) {
        const br = document.createElement('br');
        range.insertNode(br);
        range.setStartAfter(br);
        range.setEndAfter(br);
      }
      const node = document.createTextNode(seg);
      range.insertNode(node);
      range.setStartAfter(node);
      range.setEndAfter(node);
    });
    dropEmptied(leftovers);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // Shift+Enter support: insert a literal <br> at the caret via Range
  // surgery — inline-md.js's walkChildren() serializes a <br> node straight
  // back to `<br>` markdown, so this round-trips without going through the
  // DIV-boundary path (that's for browsers' own line-split artifacts, not
  // something this editor ever produces itself).
  function insertBrAtCaret() {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    // Same leftover as the toolbar's: Shift+Enter over a selection that starts
    // at the first character of an <em> left `Alpha **<br> text here.` on disk.
    pullRangeIntoItemParagraph(range); // v3.18.1 K15
    pullRangeOutOfLinkEdge(range); // v3.18.6 K30
    pullRangeBeforeFillerBr(range); // v3.18.2 K18
    const leftovers = collectLeftovers(range, editSurfaceOf(range.startContainer));
    range.deleteContents();
    spaceForNbspAt(range, { before: true, after: false }); // v3.18.2 K19
    const br = document.createElement('br');
    range.insertNode(br);
    range.setStartAfter(br);
    range.setEndAfter(br);
    // After the <br> is in place, because the <br> can land INSIDE a mark this
    // very delete emptied and that mark must then be kept. Measured, Shift+Enter
    // over a selection covering the whole of `<em>ital</em>`:
    // `Alpha <em><br></em> bold text here.` — dropping before the insert would
    // have taken that <em> and the caret's new home with it.
    dropEmptied(leftovers);
    // v3.14.0 T8: a <br> with nothing visible after it in the surface draws
    // no new line — the caret after it stays on the line above, and the next
    // character was typed BEFORE the break (measured: Shift+Enter at the end
    // of `Alpha.`, then `Z`, saved `Alpha.Z<br>`). A second, tail <br>
    // gives the new line something to stand on; the caret goes between the
    // two. inline-md.js writes nothing for a tail, so leaving straight away
    // writes the same `Alpha.<br>` as before.
    const surface = editSurfaceOf(br);
    if (surface) {
      const tail = tailBrAfter(br, surface);
      if (tail === false) {
        const t = document.createElement('br');
        t.setAttribute('data-ed-tail', '1');
        br.parentNode.insertBefore(t, br.nextSibling);
      }
      range.setStartAfter(br);
      range.setEndAfter(br);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }
  // What follows `br` inside `surface`: a tail <br> that is already there
  // (returned), something visible — text, an image, another <br> (true) — or
  // nothing (false).
  function tailBrAfter(br, surface) {
    const w = document.createTreeWalker(surface, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    w.currentNode = br;
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.nodeType === 3) { if (n.data.length) return true; continue; }
      if (n.nodeName === 'BR') return n.getAttribute('data-ed-tail') === '1' ? n : true;
      if (n.nodeName === 'IMG') return true;
    }
    return false;
  }

  // The last child of `surface` that is not a comment and not an empty text
  // node: comments show nothing, so the "last thing on the line" looks past
  // them (v3.17.11 R5).
  function lastShownChild(surface) {
    let n = surface.lastChild;
    while (n && (n.nodeType === 8 || (n.nodeType === 3 && n.data === ''))) n = n.previousSibling;
    return n;
  }
  // v3.17.11 R5 (M-empty): the comments of `holder`, a side that holds no
  // text, appended to `into`, so a join keeps them (the walk writes them; a
  // whitespace-only one is its own guard and goes).
  function carryComments(holder, into) {
    const found = [];
    const w = document.createTreeWalker(holder, NodeFilter.SHOW_COMMENT);
    for (let n = w.nextNode(); n; n = w.nextNode()) if (n.data.trim() !== '') found.push(n);
    found.forEach((n) => into.appendChild(n));
  }

  // Where a collapsed caret sits in `surface`: 'start' (nothing before it),
  // 'end' (nothing after it, a trailing <br> that is the surface's last child
  // aside — comments, and when not `strict` ASCII whitespace, after it
  // included, v3.17.11 R5 / v3.17.12 R1), 'empty' (both), 'middle', or null when the selection is not a
  // collapsed caret inside `surface`. "Nothing" is no <br>, no <img> and no
  // text but whitespace — whitespace at the split point is dropped anyway, so
  // a caret after a trailing space is at the end. `strict` (Backspace /
  // Delete) counts whitespace as text: there the key would delete it.
  function caretPlace(surface, strict) {
    const sel = window.getSelection();
    if (!surface || !sel.rangeCount || !sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    if (!surface.contains(r.startContainer)) return null;
    const before = document.createRange();
    before.selectNodeContents(surface);
    before.setEnd(r.startContainer, r.startOffset);
    const after = document.createRange();
    after.selectNodeContents(surface);
    after.setStart(r.startContainer, r.startOffset);
    // v3.17.11 R5: a comment after the trailing <br> (an emptied `Alpha
    // <!-- keep -->` holds `<br><!-- keep -->`) does not hide it. Before, the
    // <br> counted as content after the caret: 'start', not 'empty', and
    // Enter sent the caret, and the next key, into the block below.
    // v3.17.12 R1: nor does whitespace text when whitespace is nothing (not
    // `strict`): an emptied `Alpha </span> <!-- k -->` holds
    // `<br><!--…--> <!-- k -->`, and Enter typed the next key into it. ASCII
    // whitespace only (R8): an NBSP after a Shift+Enter <br> is a typed space
    // on a line of its own.
    let last = lastShownChild(surface);
    while (!strict && last && (last.nodeType === 8 || (last.nodeType === 3 && /^[ \t\n\r]*$/.test(last.data)))) {
      last = last.previousSibling;
    }
    if (last && last.nodeName === 'BR' && after.isPointInRange(last, 0)) after.setEndBefore(last);
    const holds = (range) => {
      const frag = range.cloneContents();
      const text = strict ? frag.textContent : frag.textContent.replace(/\s+/g, '');
      return text !== '' || !!frag.querySelector('br, img');
    };
    const b = holds(before);
    const a = holds(after);
    if (!b && !a) return 'empty';
    if (!b) return 'start';
    if (!a) return 'end';
    return 'middle';
  }

  // Inline elements holding nothing a serializer emits (no text, no <br>, no
  // <img>) are removed, deepest first — the empty `<a>` or `<strong>` a split
  // right at a mark's edge leaves on one side would otherwise come back as
  // `[](url)` or `****`.
  function dropEmptyInlines(root) {
    Array.prototype.slice.call(root.querySelectorAll('*')).reverse().forEach((el) => {
      if (el.nodeName === 'BR' || el.nodeName === 'IMG') return;
      if (el.textContent === '' && !el.querySelector('br, img')) el.parentNode.removeChild(el);
    });
  }
  // The first (`atEnd` false) or last leaf node under `root`, or null.
  function edgeLeaf(root, atEnd) {
    let n = atEnd ? root.lastChild : root.firstChild;
    while (n && n.nodeType === 1 && (atEnd ? n.lastChild : n.firstChild)) n = atEnd ? n.lastChild : n.firstChild;
    return n;
  }
  // D5 on one half: its whitespace at the split point (the end of the left
  // half, the start of the right one) — a soft-wrap newline included — plus
  // one hard break (<br>) on that edge. Fix round 1 (C2): the newline was
  // kept, so a split at a soft wrap wrote an extra blank line, the right half
  // landed one line below where the caret was sent, and the next key was
  // lost (measured: `Alpha one\n\n\nbravo two.`, caret null).
  function trimSplitEdge(root, atEnd) {
    root.normalize();
    dropEmptyInlines(root);
    const br = edgeLeaf(root, atEnd);
    if (br && br.nodeName === 'BR') { br.parentNode.removeChild(br); dropEmptyInlines(root); }
    for (;;) {
      const leaf = edgeLeaf(root, atEnd);
      if (!leaf || leaf.nodeType !== 3) return;
      const t = atEnd ? leaf.data.replace(/[ \t\r\n ]+$/, '') : leaf.data.replace(/^[ \t\r\n ]+/, '');
      if (t === leaf.data) return;
      if (t !== '') { leaf.data = t; return; }
      leaf.parentNode.removeChild(leaf);
      dropEmptyInlines(root);
    }
  }

  // Moves [caret, end of `surface`] into a new provisional paragraph — an
  // id-less `.ed-block[data-block-type="paragraph"]` right after the source
  // block — and returns its <p>, or null when the caret is not in `surface`.
  // Range surgery like splitListItemAtCaret(), so a caret inside a mark or a
  // link gives each half its own copy of it. The new block owns no line until
  // the commit's render replaces it (startBurst() opens no burst on it, R2).
  function splitSurfaceAtCaret(surface) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return null;
    const range = sel.getRangeAt(0).cloneRange();
    if (!surface.contains(range.startContainer)) return null;
    const blockEl = surface.closest('.ed-block');
    if (!blockEl || !blockEl.parentNode) return null;
    const leftovers = collectLeftovers(range, surface);
    if (!range.collapsed) range.deleteContents();
    const tail = document.createRange();
    tail.setStart(range.startContainer, range.startOffset);
    tail.setEnd(surface, surface.childNodes.length);
    collectLeftovers(tail, surface, leftovers);
    const frag = tail.extractContents();
    const newBlock = document.createElement('div');
    newBlock.className = 'ed-block';
    newBlock.setAttribute('data-block-type', 'paragraph');
    const right = document.createElement('p');
    right.appendChild(frag);
    newBlock.appendChild(right);
    blockEl.parentNode.insertBefore(newBlock, blockEl.nextSibling);
    dropEmptied(leftovers);
    // v3.18.11 K38: what the trims below drop at the seam is recorded on
    // the right half (splitBlockAtCaret() reads it for splitSeamWs).
    const WS_END = /[ \u00a0]$/;
    const WS_START = /^[ \u00a0]/;
    const leftWs = WS_END.test(surface.textContent);
    const rightWs = WS_START.test(right.textContent);
    trimSplitEdge(surface, true);
    trimSplitEdge(right, false);
    right.__seamWsDropped = { left: leftWs && !WS_END.test(surface.textContent),
      right: rightWs && !WS_START.test(right.textContent) };
    return right;
  }

  // The two halves of `surface` at the caret as detached copies, D5 applied
  // — for a transient, whose split is committed before anything is drawn.
  function halvesAtCaret(surface) {
    const at = window.getSelection().getRangeAt(0);
    const half = (left) => {
      const range = document.createRange();
      range.selectNodeContents(surface);
      if (left) range.setEnd(at.startContainer, at.startOffset);
      else range.setStart(at.startContainer, at.startOffset);
      const el = document.createElement('p');
      el.appendChild(range.cloneContents());
      trimSplitEdge(el, left);
      return el;
    };
    return { left: half(true), right: half(false) };
  }

  return {
    selectionSnapshotIn, restoreSelection, itemParagraphOf, leavesAround, spaceForNbspAt, lastCharOf, firstCharOf,
    placeCaretAtEnd, selectSurfaceContents, placeCaretAtSurfaceStart, editSurfaceOf, collectLeftovers, dropEmptied,
    insertTextAtCaret, insertBrAtCaret, tailBrAfter, lastShownChild, carryComments, caretPlace, dropEmptyInlines,
    edgeLeaf, splitSurfaceAtCaret, halvesAtCaret,
  };
}

return { create };
});
