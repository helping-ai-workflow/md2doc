'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageMarkRange` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageMarkRange = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A mark (<strong>, <em>, <code>, <del>, <u>, <a>) around a range of the page: which one is
// there, one put on, one taken off, and the range itself trimmed to its text or grown over the
// marks it cuts. Range surgery only: it neither knows the session nor records an undo step; who
// calls it does (sel-toolbar.js, link-field.js, cell-range.js).
//
// State read: nothing.
// State written: nothing.
// Gives: closestMarkAncestor, wholeSelectionMark, unwrapElement, extractRangeInto, wrapRangeIn,
//   trimRangeToText, overlappingMarks, extendRangeOverMarks, wrapRefusedInCode.
function create(page) {
  const {
    collectLeftovers, dropEmptied, codeAroundParts,
  } = page;

  // Nearest ancestor of `node` (inclusive) with tagName `tag`, stopping at
  // (and never crossing) `root` — a mark belonging to a DIFFERENT block must
  // never be treated as covering this selection.
  function closestMarkAncestor(node, tag, root) {
    let n = node;
    while (n && n !== root) {
      if (n.nodeType === 1 && n.tagName === tag) return n;
      n = n.parentNode;
    }
    return null;
  }

  // The entire selection lies within ONE mark element of `tag` iff both
  // boundary points resolve to the SAME nearest ancestor of that type — a
  // Range's content is exactly what's between its two boundary points in
  // document order, so both being inside the same single element guarantees
  // everything between them is too.
  function wholeSelectionMark(range, tag, root) {
    const startMark = closestMarkAncestor(range.startContainer, tag, root);
    const endMark = closestMarkAncestor(range.endContainer, tag, root);
    return (startMark && startMark === endMark) ? startMark : null;
  }

  // Removes `el`, keeping its children in place at the same position.
  // Returns a Range spanning the (now unwrapped) children so the caller can
  // restore the selection to exactly the content that was inside `el` —
  // native Range objects are "live" and auto-adjust their boundary points as
  // the DOM mutates, so this stays correct across the removals below.
  function unwrapElement(el) {
    const parent = el.parentNode;
    const kids = Array.prototype.slice.call(el.childNodes);
    kids.forEach((k) => parent.insertBefore(k, el));
    parent.removeChild(el);
    if (kids.length === 0) return null;
    const r = document.createRange();
    r.setStartBefore(kids[0]);
    r.setEndAfter(kids[kids.length - 1]);
    return r;
  }

  // Extracts the range's contents into `el`, puts `el` where the range was,
  // and drops the marks the extraction emptied — the fused form of
  // collectLeftovers() + dropEmptied() (page/caret-place.js), all an extractContents()
  // call site needs. applyMarkToggle()'s wrap branch reaches it through
  // wrapRangeIn() below; applyLinkToggleBody()'s new-link path calls it
  // directly. A native Ctrl+B does not arrive here at all: outside a table
  // cell range client.js binds no Ctrl/Cmd + b/i/u, so that keystroke reaches
  // the contenteditable as the browser's own execCommand and produces a <b>
  // (with a range standing, handleCellRangeKeydown() takes it instead). The journey suite drives
  // that keystroke and the toolbar button side by side, each with its own tag
  // pattern, for exactly that reason.
  function extractRangeInto(range, el, root) {
    const leftovers = collectLeftovers(range, root);
    el.appendChild(range.extractContents());
    range.insertNode(el);
    dropEmptied(leftovers);
    return el;
  }

  // Wraps the range's contents in a brand-new `<tag>` element via Range
  // surgery (extractContents/insertNode — plain DOM Range methods, NOT
  // execCommand). Returns a Range spanning the new element's contents.
  function wrapRangeIn(range, tag, root) {
    const el = extractRangeInto(range, document.createElement(tag.toLowerCase()), root);
    const r = document.createRange();
    const ends = tag === 'CODE' ? codeAroundParts(el) : [el, el];
    r.setStart(ends[0], 0);
    r.setEnd(ends[1], ends[1].childNodes.length);
    return r;
  }

  // v3.2.1: 在字元空間修剪 Range 的前後空白，再交給 wrapRangeIn()。
  // 不用 startOffset/endOffset 步進：當邊界容器是【元素節點】時那些 offset
  // 索引的是【子節點】而非字元，一次遞減會跳過整個文字節點。實測人類拖曳
  // 選取 105 次都不會產生元素邊界，但編輯器自己的 reselectAndReposition() 會。
  function trimRangeToText(range) {
    const parts = [];
    const take = (n) => {
      const len = n.data.length;
      let a, b;
      try { a = range.comparePoint(n, 0); b = range.comparePoint(n, len); }
      catch (e) { return; }
      if (b < 0 || a > 0) return;                 // 整個節點落在範圍外
      const from = (n === range.startContainer && n.nodeType === 3) ? range.startOffset : 0;
      const to = (n === range.endContainer && n.nodeType === 3) ? range.endOffset : len;
      if (to > from) parts.push({ n: n, from: from, to: to });
    };
    const root = range.commonAncestorContainer;
    const walk = (node) => {
      if (node.nodeType === 3) { take(node); return; }
      for (let c = node.firstChild; c; c = c.nextSibling) walk(c);
    };
    // v3.2.1 review: root.nodeType === 3 的情況已經由 walk() 自己的
    // `node.nodeType === 3` 分支正確處理（single-text-node 選取時
    // startContainer/endContainer 必為同一個 text node，也就是這裡的
    // root——take() 的 `n === range.startContainer`／`n === range.endContainer`
    // 判斷照樣成立）。原本 `root.nodeType === 3 ? root : root` 兩支完全相同，
    // 是無效的死碼，這裡直接呼叫 walk(root)；journey 測試（選取整個落在單一
    // text node 內）已驗證這條路徑產出正確的 from/to。
    walk(root);
    if (!parts.length) return false;
    // 從頭砍掉空白
    while (parts.length) {
      const p = parts[0];
      while (p.from < p.to && /\s/.test(p.n.data[p.from])) p.from++;
      if (p.from < p.to) break;
      parts.shift();
    }
    // 從尾砍掉空白
    while (parts.length) {
      const p = parts[parts.length - 1];
      while (p.to > p.from && /\s/.test(p.n.data[p.to - 1])) p.to--;
      if (p.to > p.from) break;
      parts.pop();
    }
    if (!parts.length) return false;              // 全空白選取 → 不包裝
    range.setStart(parts[0].n, parts[0].from);
    range.setEnd(parts[parts.length - 1].n, parts[parts.length - 1].to);
    return true;
  }

  // Marks of `tag` that the range overlaps (fully or partially) — called
  // only AFTER wholeSelectionMark() has already returned null, so any hit
  // here is by construction a partial-overlap case (see the toggle-policy
  // comment above).
  function overlappingMarks(range, tag, root) {
    return Array.prototype.slice.call(root.querySelectorAll(tag))
      .filter((m) => range.intersectsNode(m));
  }

  // Extends `range` outward to fully cover every mark in `marks` — Range
  // boundary points are live, so growing the range here is what makes the
  // later unwrap step remove the WHOLE mark instead of splitting it.
  function extendRangeOverMarks(range, marks) {
    const extended = range.cloneRange();
    marks.forEach((m) => {
      const mr = document.createRange();
      mr.selectNode(m);
      if (mr.compareBoundaryPoints(Range.START_TO_START, extended) < 0) extended.setStartBefore(m);
      if (mr.compareBoundaryPoints(Range.END_TO_END, extended) > 0) extended.setEndAfter(m);
    });
    return extended;
  }

  // v3.17.8 D2: Markdown cannot hold a mark inside a code span (serializeCode()
  // writes the code's textContent), so a WRAP of anything but the code itself is
  // refused when the selection lies wholly inside one <code>. One helper, read
  // by selectionMarkStates() (the buttons' 'inert') and by the actions (the
  // keyboard reaches them without a button), so the two cannot drift. Unwrapping
  // a mark that wraps the code from outside stays allowed: that is spellable.
  function wrapRefusedInCode(range, tag, root) {
    return tag !== 'CODE' && !!wholeSelectionMark(range, 'CODE', root);
  }

  return {
    closestMarkAncestor, wholeSelectionMark, unwrapElement, extractRangeInto, wrapRangeIn,
    trimRangeToText, overlappingMarks, extendRangeOverMarks, wrapRefusedInCode,
  };
}

return { create };

});
