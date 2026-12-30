'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageQuoteKeys` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageQuoteKeys = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The keys inside a quote or a callout: Enter, Backspace, Delete and Tab in its
// paragraphs, its list items and the quotes nested in it, `> ` typed to nest a
// paragraph, and the quote turned back into paragraphs. All of it is DOM inside the
// burst, except that last one, which writes. The body itself is quote-body.js.
//
// Document: blocks.
// State read: currentBurst, switching.
// State written: nothing.
// Gives: quoteParaOf, wireQuoteNestShortcut, quoteParaFill, quoteLiOf, handleQuoteKeydown.
function create(page) {
  const {
    pageState, docState, inlineMd, flightActive, unseenIn, unquoted, quoteTaskBox, caretPlace, dropEmptyInlines,
    openEdgeParagraph, keepFailedEdgeEnter, settleEnterSource, startStructuralKey, trackStructuralKey,
    structuralKeyFailed, focusBlockAtLineOffset, commitTypingThenStructure, typedInBurst,
    replaceEmptiedBlockWithTransient, endBurstWithoutResolve, snapBurstIfActive,
  } = page;

  // ── v3.28.0: keys inside a quote / callout body ────────────────────────
  // The body (.ed-quote-body) holds one <p> per Markdown paragraph. Enter
  // splits the paragraph at the caret (Notion: a new line inside the quote;
  // Shift+Enter stays a line break), Backspace at a paragraph's start joins
  // it to the one above, and at the FIRST paragraph's start turns the block
  // into paragraphs (an empty one goes, quoteToParagraph()). Delete at a
  // paragraph's end joins the next one; at the last it does nothing. All of
  // it is DOM inside the burst (one snapshot each), committed when the burst
  // resolves, except the conversion, which is a structural commit.
  // v3.35.0: or a paragraph of a quote nested in the body, at any depth.
  function quoteParaOf(editEl, node) {
    let n = node;
    while (n && n !== editEl) {
      const up = n.parentNode;
      if (n.nodeType === 1 && n.nodeName === 'P' && up &&
          (up === editEl || (up.nodeName === 'BLOCKQUOTE' && editEl.contains(up)))) return n;
      if (up === editEl) return null;
      n = up;
    }
    return null;
  }
  // ── v3.35.0: a quote nested in a quote / callout, in place ─────────────
  // (approved preview BACzkzWkha4NPPveTbkhKq, choice A). A nested quote is a
  // <blockquote> inside the body, drawn as the reader draws it (its grey line
  // only); its paragraphs are the body's own surface. Leaving a level takes
  // two steps, as a list does: Enter in the empty LAST paragraph of a nested
  // quote moves it out one level (the quote goes when that was all it held);
  // Backspace at the start of a nested quote's FIRST paragraph moves it out
  // one level, just above what is left of that quote; Backspace at the start
  // of a paragraph right after a nested quote joins it to that quote's last
  // paragraph (an empty one goes back into it, the first step undone); `> `
  // typed at a paragraph's start moves it in one level (into the quote right
  // above or below it, when there is one). DOM inside the burst, like every
  // key here.
  function quoteEmptyPara(p) {
    return p.textContent.replace(/\u200b/g, '') === '' && !p.querySelector('img, [data-md2doc-math]');
  }
  function quoteIsNested(box) {
    return !!box && box.nodeName === 'BLOCKQUOTE' && !box.classList.contains('callout');
  }
  function quoteDropIfHollow(box) {
    if (quoteIsNested(box) && !box.firstElementChild) box.remove();
  }
  function quoteCaretAtStart(p) {
    const r = document.createRange();
    r.setStart(p, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  // Enter in the empty last paragraph of a nested quote: one level out.
  function quoteUnnestLast(p) {
    const box = p.parentNode;
    box.parentNode.insertBefore(p, box.nextSibling);
    quoteDropIfHollow(box);
    quoteCaretAtStart(p);
  }
  // Backspace at the start of a nested quote's first paragraph: one level
  // out, above what is left of that quote.
  function quoteUnnestFirst(p) {
    const box = p.parentNode;
    box.parentNode.insertBefore(p, box);
    quoteDropIfHollow(box);
    quoteCaretAtStart(p);
  }
  // Backspace at the start of a paragraph right after a nested quote.
  // false when that quote ends in something a paragraph cannot join (code).
  function quoteJoinIntoNested(p, quote) {
    let box = quote;
    let last = box.lastElementChild;
    while (last && quoteIsNested(last)) { box = last; last = box.lastElementChild; }
    if (quoteEmptyPara(p)) {
      box.appendChild(p);
      quoteCaretAtStart(p);
      return true;
    }
    let target = null;
    if (last && last.nodeName === 'P') target = last;
    else if (last && (last.nodeName === 'UL' || last.nodeName === 'OL') && last.lastElementChild) target = quoteDeepestLast(last.lastElementChild);
    if (!target) return false;
    const joint = quoteMoveOwnInto(p, target);
    p.remove();
    placeAtTextOffset(target, joint);
    return true;
  }
  // `> ` typed at a paragraph's start: one level in.
  function quoteNestPara(p) {
    const prev = p.previousElementSibling;
    const next = p.nextElementSibling;
    let box;
    if (quoteIsNested(prev)) { box = prev; box.appendChild(p); } else {
      box = document.createElement('blockquote');
      p.parentNode.insertBefore(box, p);
      box.appendChild(p);
    }
    if (quoteIsNested(next)) {
      while (next.firstChild) box.appendChild(next.firstChild);
      next.remove();
    }
    quoteParaFill(p);
    quoteCaretAtStart(p);
  }
  function wireQuoteNestShortcut() {
    document.addEventListener('input', (e) => {
      if (e.inputType !== 'insertText' || e.isComposing || flightActive() || pageState.switching) return;
      if (e.data !== ' ' && e.data !== '\u00a0') return;
      const editEl = e.target && e.target.closest ? e.target.closest('.ed-quote-body.ed-wys-armed') : null;
      if (!editEl || !pageState.currentBurst || pageState.currentBurst.editEl !== editEl) return;
      const sel = window.getSelection();
      if (!sel.rangeCount || !sel.isCollapsed || quoteLiOf(editEl, sel.anchorNode)) return;
      const p = quoteParaOf(editEl, sel.anchorNode);
      if (!p) return;
      const r = document.createRange();
      r.setStart(p, 0);
      r.setEnd(sel.anchorNode, sel.anchorOffset);
      if (!/^>[ \u00a0]$/.test(r.toString())) return;
      snapBurstIfActive(editEl, 'quote-nest-pre');
      r.deleteContents();
      dropEmptyInlines(p);
      quoteNestPara(p);
      snapBurstIfActive(editEl, 'quote-nest');
    });
  }
  // v3.32.0: the IMMEDIATE sibling, and only when it is a paragraph (a list
  // or a code island between two paragraphs is not joined across).
  function quoteSiblingPara(p, dir) {
    const n = dir < 0 ? p.previousElementSibling : p.nextElementSibling;
    return n && n.nodeName === 'P' ? n : null;
  }
  function quoteParaFill(p) {
    dropEmptyInlines(p);
    if (p.textContent === '' && !p.querySelector('br, img')) {
      const br = document.createElement('br');
      br.setAttribute('data-ed-tail', '1');
      p.appendChild(br);
    }
  }
  function quoteParaTrimTail(p) {
    const last = p.lastChild;
    if (last && last.nodeName === 'BR' && (last.getAttribute('data-ed-tail') === '1' || p.childNodes.length === 1)) last.remove();
  }
  // ── v3.32.0: list items inside a quote / callout body ──────────────────
  // An item is the body's own <li> (inline text, then at most one sublist).
  // The keys do what they do on a list outside a quote (approved preview
  // Gnp7vmRxo9F7T6jkx9rGpT): Enter splits the item (the tail and the
  // sublist go to the new one), Tab makes it the last child of the item
  // above (its own children stay at their depth, now its siblings),
  // Shift+Tab lifts it one level (the items after it become its children),
  // Backspace at its start lifts a nested item and turns a top-level one into
  // a paragraph where it stands (v3.34.0, owner decision), Delete at its end
  // pulls the next item up. An empty item under Enter is lifted when nested;
  // at the top level it becomes a paragraph after the list (the list is
  // split there), and Enter in that empty paragraph, the body's last, leaves
  // the box (two steps, preview choice A). All of it is DOM inside the burst,
  // committed with it, like the paragraph keys below.
  function quoteLiOf(editEl, node) {
    let n = node && node.nodeType === 3 ? node.parentNode : node;
    while (n && n !== editEl && n.nodeName !== 'LI') n = n.parentNode;
    return n && n !== editEl && n.nodeName === 'LI' && editEl.contains(n) ? n : null;
  }
  function quoteLiSub(li) {
    for (let k = li.lastElementChild; k; k = k.previousElementSibling) {
      if (k.nodeName === 'UL' || k.nodeName === 'OL') return k;
    }
    return null;
  }
  function quoteLiNested(li) {
    return !!li.parentNode && !!li.parentNode.parentNode && li.parentNode.parentNode.nodeName === 'LI';
  }
  // v3.34.0: the element that holds an item's own text: the <li> itself, its
  // one <p> in a loose list, and in a task item the `span.task-text` after its
  // checkbox (inline-md.js quoteItemOwn() reads the same three).
  function quoteLiHost(li) {
    let h = li;
    const p = li.firstElementChild;
    if (p && p.nodeName === 'P' && (!p.nextElementSibling || p.nextElementSibling === quoteLiSub(li))) h = p;
    const t = h.querySelector(':scope > span.task-text');
    return t || h;
  }
  // A new item shaped like `li` (a loose item's <p>, a task item's unchecked
  // box and text holder), empty; its text holder is returned with it.
  function quoteItemShell(li) {
    const nl = document.createElement('li');
    let host = nl;
    if (li.firstElementChild && li.firstElementChild.nodeName === 'P' && quoteLiHost(li) !== li) {
      host = document.createElement('p');
      nl.appendChild(host);
    }
    if (li.querySelector(':scope > .ed-li-check, :scope > p > .ed-li-check')) {
      nl.className = 'task-item';
      host.appendChild(quoteTaskBox(false, ''));
      const t = document.createElement('span');
      t.className = 'task-text';
      host.appendChild(t);
      host = t;
    }
    return { li: nl, host };
  }
  // The item's own text as a range (everything before its sublist).
  function quoteLiOwnRange(li) {
    const r = document.createRange();
    const host = quoteLiHost(li);
    if (host !== li) { r.selectNodeContents(host); return r; }
    r.setStart(li, 0);
    const sub = quoteLiSub(li);
    if (sub) r.setEndBefore(sub); else r.setEnd(li, li.childNodes.length);
    return r;
  }
  // The last node of the item's own text, where a filler <br> sits.
  function quoteLiTail(li) {
    const host = quoteLiHost(li);
    if (host !== li) return host.lastChild;
    const sub = quoteLiSub(li);
    return sub ? sub.previousSibling : li.lastChild;
  }
  function quoteLiOwnEmpty(li) {
    const frag = quoteLiOwnRange(li).cloneContents();
    return frag.textContent.replace(/[\s\u200b]/g, '') === '' && !frag.querySelector('img, [data-md2doc-math]');
  }
  function quoteLiFill(li) {
    if (!quoteLiOwnEmpty(li)) {
      const tail = quoteLiTail(li);
      if (tail && tail.nodeName === 'BR' && tail.getAttribute('data-ed-tail') === '1') tail.remove();
      return;
    }
    if (quoteLiOwnRange(li).cloneContents().querySelector('br')) return;
    const br = document.createElement('br');
    br.setAttribute('data-ed-tail', '1');
    const host = quoteLiHost(li);
    if (host !== li) host.appendChild(br); else li.insertBefore(br, quoteLiSub(li));
  }
  // The caret as an offset into the item's own text, and back.
  function quoteLiCaret(li) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return 0;
    const r = quoteLiOwnRange(li);
    const at = sel.getRangeAt(0);
    if (r.comparePoint(at.startContainer, at.startOffset) !== 0) return 0;
    r.setEnd(at.startContainer, at.startOffset);
    return r.toString().length;
  }
  function quoteLiPlace(li, offset) {
    const own = quoteLiOwnRange(li);
    const walker = document.createTreeWalker(li, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let left = offset;
    let t;
    let placed = false;
    while ((t = walker.nextNode())) {
      if (own.comparePoint(t, 0) !== 0) break;
      if (left <= t.data.length) { r.setStart(t, left); placed = true; break; }
      left -= t.data.length;
    }
    if (!placed) {
      const host = quoteLiHost(li);
      const sub = quoteLiSub(li);
      const tail = quoteLiTail(li);
      if (tail && tail.nodeName === 'BR' && tail.getAttribute('data-ed-tail') === '1') r.setStartBefore(tail);
      else if (host !== li) r.setStart(host, host.childNodes.length);
      else if (sub) r.setStartBefore(sub);
      else r.setStart(li, li.childNodes.length);
    }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function quoteNewList(like) {
    const l = document.createElement(like.nodeName === 'OL' ? 'ol' : 'ul');
    return l;
  }
  function quoteDropIfEmpty(list) {
    if (list && !list.querySelector(':scope > li')) list.remove();
  }
  function quoteIndentLi(li) {
    let prev = li.previousElementSibling;
    while (prev && prev.nodeName !== 'LI') prev = prev.previousElementSibling;
    if (!prev) return false;
    const at = quoteLiCaret(li);
    let target = quoteLiSub(prev);
    if (!target) { target = quoteNewList(li.parentNode); prev.appendChild(target); }
    const own = quoteLiSub(li);
    target.appendChild(li);
    if (own) {
      let after = li;
      Array.prototype.slice.call(own.children).forEach((k) => { target.insertBefore(k, after.nextSibling); after = k; });
      own.remove();
    }
    quoteLiPlace(li, at);
    return true;
  }
  function quoteOutdentLi(li, caretAt) {
    if (!quoteLiNested(li)) return false;
    const at = caretAt === undefined ? quoteLiCaret(li) : caretAt;
    const list = li.parentNode;
    const parentLi = list.parentNode;
    const following = [];
    for (let k = li.nextElementSibling; k; k = k.nextElementSibling) following.push(k);
    if (following.length) {
      let sub = quoteLiSub(li);
      if (!sub) { sub = quoteNewList(list); li.appendChild(sub); }
      following.forEach((k) => sub.appendChild(k));
    }
    parentLi.parentNode.insertBefore(li, parentLi.nextSibling);
    quoteDropIfEmpty(list);
    quoteLiPlace(li, at);
    return true;
  }
  function quoteOlStart(list) {
    return list.nodeName === 'OL' ? (parseInt(list.getAttribute('start'), 10) || 1) : 1;
  }
  // A top-level empty item becomes a paragraph after its list (the items
  // after it go on in a list of their own, numbered on from where they were).
  function quoteLiToParagraphAfter(li) {
    const list = li.parentNode;
    const p = document.createElement('p');
    const following = [];
    for (let k = li.nextElementSibling; k; k = k.nextElementSibling) following.push(k);
    const index = Array.prototype.indexOf.call(list.children, li);
    list.parentNode.insertBefore(p, list.nextSibling);
    if (following.length) {
      const rest = quoteNewList(list);
      if (list.nodeName === 'OL') rest.setAttribute('start', String(quoteOlStart(list) + index + 1));
      following.forEach((k) => rest.appendChild(k));
      list.parentNode.insertBefore(rest, p.nextSibling);
    }
    li.remove();
    quoteDropIfEmpty(list);
    quoteParaFill(p);
    return p;
  }
  // The last item in document order under `li` (itself when it has no
  // sublist): what is just above the next item or paragraph.
  function quoteDeepestLast(li) {
    let n = li;
    for (let sub = quoteLiSub(n); sub && sub.lastElementChild; sub = quoteLiSub(n)) n = sub.lastElementChild;
    return n;
  }
  function quoteMoveOwnInto(from, to) {
    const tailBr = (li) => {
      const t = quoteLiTail(li);
      if (t && t.nodeName === 'BR' && (t.getAttribute('data-ed-tail') === '1' || quoteLiOwnEmpty(li))) t.remove();
    };
    if (to.nodeName === 'LI') tailBr(to); else quoteParaTrimTail(to);
    const joint = to.nodeName === 'LI' ? quoteLiOwnRange(to).toString().length : to.textContent.length;
    const frag = from.nodeName === 'LI' ? quoteLiOwnRange(from).extractContents() : (() => {
      const r = document.createRange(); r.selectNodeContents(from); return r.extractContents();
    })();
    const brs = frag.querySelectorAll('br[data-ed-tail="1"]');
    Array.prototype.forEach.call(brs, (b) => b.remove());
    if (to.nodeName === 'LI') {
      const host = quoteLiHost(to);
      if (host !== to) host.appendChild(frag); else to.insertBefore(frag, quoteLiSub(to));
    } else to.appendChild(frag);
    return joint;
  }
  function placeAtTextOffset(el, offset) {
    if (el.nodeName === 'LI') { quoteLiFill(el); quoteLiPlace(el, offset); return; }
    quoteParaFill(el);
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const r = document.createRange();
    let left = offset;
    let t;
    let placed = false;
    while ((t = walker.nextNode())) {
      if (left <= t.data.length) { r.setStart(t, left); placed = true; break; }
      left -= t.data.length;
    }
    if (!placed) r.setStart(el, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  function quoteLiKeydown(e, editEl, li, sel) {
    const step = (reason, fn) => {
      e.preventDefault();
      snapBurstIfActive(editEl, reason + '-pre');
      fn();
      snapBurstIfActive(editEl, reason);
      return true;
    };
    if (e.key === 'Tab') {
      if (e.shiftKey) return step('quote-li-outdent', () => quoteOutdentLi(li));
      return step('quote-li-indent', () => quoteIndentLi(li));
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      const r = sel.getRangeAt(0);
      return step('quote-li-enter', () => {
        if (!r.collapsed) r.deleteContents();
        if (quoteLiOwnEmpty(li)) {
          if (quoteLiNested(li)) { quoteOutdentLi(li, 0); return; }
          // RULING F-Q, as outside: an empty item that owns a sublist stays.
          if (quoteLiSub(li)) return;
          const p = quoteLiToParagraphAfter(li);
          placeAtTextOffset(p, 0);
          return;
        }
        const tail = quoteLiOwnRange(li);
        const at = sel.getRangeAt(0);
        tail.setStart(at.startContainer, at.startOffset);
        const sub = quoteLiSub(li);
        // v3.34.0: the new item is shaped like this one (a task item makes an
        // unchecked task item, as outside a quote; a loose item keeps its <p>).
        const shell = quoteItemShell(li);
        const nl = shell.li;
        shell.host.appendChild(tail.extractContents());
        if (sub) nl.appendChild(sub);
        li.parentNode.insertBefore(nl, li.nextSibling);
        quoteLiFill(li);
        quoteLiFill(nl);
        quoteLiPlace(nl, 0);
      });
    }
    if ((e.key !== 'Backspace' && e.key !== 'Delete') || e.shiftKey || !sel.isCollapsed) return false;
    const own = quoteLiOwnRange(li).toString().replace(/\u200b/g, '');
    const at = quoteLiCaret(li);
    if (e.key === 'Backspace') {
      if (at !== 0) return false;
      if (quoteLiNested(li)) return step('quote-li-outdent', () => quoteOutdentLi(li, 0));
      // v3.34.0 (owner decision): a top-level item becomes a paragraph where
      // it stands, as outside a quote: the list splits around it, its own
      // children rise to the top level ahead of the items after it, and those
      // go on in a list of their own (numbered from 1 again, as outside).
      return step('quote-li-para', () => {
        const list = li.parentNode;
        const p = document.createElement('p');
        quoteMoveOwnInto(li, p);
        const sub = quoteLiSub(li);
        const rest = (sub ? Array.prototype.slice.call(sub.children) : []);
        for (let k = li.nextElementSibling; k; k = k.nextElementSibling) rest.push(k);
        list.parentNode.insertBefore(p, list.nextSibling);
        if (rest.length) {
          const tail = quoteNewList(list);
          rest.forEach((k) => tail.appendChild(k));
          list.parentNode.insertBefore(tail, p.nextSibling);
        }
        li.remove();
        quoteDropIfEmpty(list);
        placeAtTextOffset(p, 0);
      });
    }
    if (at < own.length) return false;
    let next = li.nextElementSibling;
    while (next && next.nodeName !== 'LI') next = next.nextElementSibling;
    e.preventDefault();
    if (quoteLiSub(li) || !next || quoteLiSub(next)) return true;
    return step('quote-li-join', () => {
      const joint = quoteMoveOwnInto(next, li);
      const list = next.parentNode;
      next.remove();
      quoteDropIfEmpty(list);
      placeAtTextOffset(li, joint);
    });
  }
  function handleQuoteKeydown(e, editEl) {
    if (e.isComposing || e.keyCode === 229) return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    const sel = window.getSelection();
    if (!sel.rangeCount) return false;
    const li = quoteLiOf(editEl, sel.getRangeAt(0).startContainer);
    if (li) return quoteLiKeydown(e, editEl, li, sel);
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      const r = sel.getRangeAt(0);
      if (!r.collapsed) r.deleteContents();
      const p = quoteParaOf(editEl, r.startContainer);
      if (!p) return true;
      // v3.35.0: the empty last paragraph of a nested quote: one level out.
      if (p.parentNode !== editEl && quoteEmptyPara(p) && !p.nextElementSibling) {
        snapBurstIfActive(editEl, 'quote-unnest-pre');
        quoteUnnestLast(p);
        snapBurstIfActive(editEl, 'quote-unnest');
        return true;
      }
      // v3.32.0, the second step out (preview choice A): Enter in an empty
      // paragraph that ends a body holding something else leaves the box;
      // the paragraph goes and a new one opens below the quote.
      if (p.textContent.replace(/\u200b/g, '') === '' && !p.querySelector('img, [data-md2doc-math]') &&
          !p.nextElementSibling && p.previousElementSibling) {
        const burst = pageState.currentBurst;
        const blockEl = editEl.closest('.ed-block');
        snapBurstIfActive(editEl, 'quote-leave-pre');
        p.remove();
        snapBurstIfActive(editEl, 'quote-leave');
        startStructuralKey();
        trackStructuralKey((async () => {
          const live = await settleEnterSource(burst, blockEl);
          if (!live) { keepFailedEdgeEnter(burst, editEl, 'end'); return; }
          openEdgeParagraph(live, 'end', true);
        })()).catch(structuralKeyFailed);
        return true;
      }
      snapBurstIfActive(editEl, 'quote-split-pre');
      const tail = document.createRange();
      tail.setStart(r.startContainer, r.startOffset);
      tail.setEnd(p, p.childNodes.length);
      const np = document.createElement('p');
      np.appendChild(tail.extractContents());
      p.parentNode.insertBefore(np, p.nextSibling);
      quoteParaTrimTail(np);
      quoteParaFill(p);
      quoteParaFill(np);
      const at = document.createRange();
      at.setStart(np, 0);
      at.collapse(true);
      sel.removeAllRanges();
      sel.addRange(at);
      snapBurstIfActive(editEl, 'quote-split');
      return true;
    }
    if (e.shiftKey || (e.key !== 'Backspace' && e.key !== 'Delete') || !sel.isCollapsed) return false;
    const p = quoteParaOf(editEl, sel.getRangeAt(0).startContainer);
    if (!p) return false;
    const place = caretPlace(p, true);
    const dir = e.key === 'Backspace' ? -1 : 1;
    if (dir < 0 ? (place !== 'start' && place !== 'empty') : (place !== 'end' && place !== 'empty')) return false;
    const other = quoteSiblingPara(p, dir);
    e.preventDefault();
    if (!other) {
      const beside = dir < 0 ? p.previousElementSibling : p.nextElementSibling;
      // v3.32.0: Backspace at the start of a paragraph right after a list
      // joins it to the list's last item (an empty one becomes an empty item
      // again: the first step out, undone).
      if (dir < 0 && beside && (beside.nodeName === 'UL' || beside.nodeName === 'OL')) {
        snapBurstIfActive(editEl, 'quote-join-pre');
        if (p.textContent.replace(/\u200b/g, '') === '' && !p.querySelector('img, [data-md2doc-math]')) {
          const last = beside.lastElementChild;
          const li = last && last.nodeName === 'LI' ? quoteItemShell(last).li : document.createElement('li');
          beside.appendChild(li);
          p.remove();
          placeAtTextOffset(li, 0);
        } else {
          const target = quoteDeepestLast(beside.lastElementChild);
          const joint = quoteMoveOwnInto(p, target);
          p.remove();
          placeAtTextOffset(target, joint);
        }
        snapBurstIfActive(editEl, 'quote-join');
        return true;
      }
      // v3.35.0: right after a nested quote: into it.
      if (dir < 0 && quoteIsNested(beside)) {
        snapBurstIfActive(editEl, 'quote-join-pre');
        quoteJoinIntoNested(p, beside);
        snapBurstIfActive(editEl, 'quote-join');
        return true;
      }
      // v3.35.0: the first paragraph of a nested quote: one level out.
      if (dir < 0 && !beside && p.parentNode !== editEl) {
        snapBurstIfActive(editEl, 'quote-unnest-pre');
        quoteUnnestFirst(p);
        snapBurstIfActive(editEl, 'quote-unnest');
        return true;
      }
      if (beside || dir > 0) return true;
      const burst = pageState.currentBurst;
      startStructuralKey();
      trackStructuralKey(quoteToParagraph(burst, editEl)).catch(structuralKeyFailed);
      return true;
    }
    snapBurstIfActive(editEl, 'quote-join-pre');
    const upper = dir < 0 ? other : p;
    const lower = dir < 0 ? p : other;
    quoteParaTrimTail(upper);
    quoteParaTrimTail(lower);
    const joint = upper.childNodes.length;
    while (lower.firstChild) upper.appendChild(lower.firstChild);
    lower.remove();
    quoteParaFill(upper);
    const at = document.createRange();
    at.setStart(upper, Math.min(joint, upper.childNodes.length));
    at.collapse(true);
    sel.removeAllRanges();
    sel.addRange(at);
    snapBurstIfActive(editEl, 'quote-join');
    return true;
  }
  // Backspace at the start of a quote / callout: its paragraphs become
  // ordinary paragraphs (the `>` column and the callout's marker line go),
  // the caret at the start of the first; an empty one goes, as an emptied
  // heading does (a transient paragraph where it was).
  async function quoteToParagraph(burst, editEl) {
    if (!burst || burst.blockType !== 'blockquote') return;
    const rec = docState.blocks.find((b) => b.id === burst.blockId);
    if (!rec) return;
    const kept = unquoted(unseenIn(rec));
    const text = () => [inlineMd.serializeQuoteBody(editEl).md].concat(kept).join('\n').trimEnd();
    if (inlineMd.serializeQuoteBody(editEl).md === '') { await replaceEmptiedBlockWithTransient(burst, editEl); return; }
    const typed = typedInBurst(burst);
    endBurstWithoutResolve();
    const lineMap = { ids: { [rec.id]: rec.startLine }, provisional: null };
    const ok = await commitTypingThenStructure({ typed, text: text(),
      range: (bs) => { const r = bs.find((b) => b.id === rec.id); return [r.startLine, r.endLine]; },
      oldRange: [rec.startLine, rec.endLine], lineMap,
      pending: { surfaces: [editEl], serialize: () => ({ text: text(), lineMap }) } });
    if (ok) focusBlockAtLineOffset(rec.startLine, 0);
  }

  return {
    quoteParaOf, wireQuoteNestShortcut, quoteParaFill, quoteLiOf, handleQuoteKeydown,
  };
}

return { create };
});
