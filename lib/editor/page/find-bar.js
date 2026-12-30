'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageFindBar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageFindBar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 尋找與取代: the bar, the marks it draws on the page, and one or every match replaced
// as one step. The matching is the pure lib/editor/find-md.js's.
//
// State read: blocks, pendingStructure.
// State written: lines, findBarEl.
// Gives: findMd, runFind, scheduleFindRefresh, openFindBar, closeFindBar, toggleFindBar.
function create(page) {
  const {
    pageState, commitRangeEdit, rollbackFailedRender, icons, mdPane, stack, contentEl, switchAwayFrom,
    setDirty, showBanner, showUnexpectedFailure, safeRerenderAll, screenMatchesLines,
    reconcileBlocksCommits, retryPendingStructure, commitsSettled, settleCommits, toolbarTopInset,
    captureCaretForSave, restoreCaretForSave, undo, settledHistoryStep, updateToolbar,
    exitToolbarKeynav, viewMode, commitMdText, isSaveGesture,
  } = page;

  // ── v3.27.0 (5): 尋找與取代 ─────────────────────────────────────────────
  // Ctrl+F (focus 尋找) / Ctrl+H (focus 取代為), or the toolbar's 🔍 left of
  // 大綱. Matching is find-md.js's: on each block's text as a reader sees it,
  // built from the block's SOURCE lines, so a replacement can be written back
  // through the line model (one commitRangeEdit, therefore one undo step) and
  // never into a syntax marker. The marks are drawn on the page's own text:
  // for each block the same query runs over the block's DOM text, and when it
  // finds as many matches as the source did, the k-th DOM match marks the
  // k-th source match (CSS Custom Highlight API, so the editable DOM is never
  // touched). A block where the two disagree (a burst being typed into, a
  // diagram, whose drawing is not text) is marked whole, by a box over it.
  // Code blocks and diagram / math sources are searched and replaced too
  // (find-md.js's header lists what is and is not text).
  const findMd = window.md2docFindMd || null;
  const findOpts = { caseSensitive: false, wholeWord: false };
  let findMatches = [];
  let findCurrent = -1;
  let findObserver = null;
  let findResizeObserver = null;
  let findRefreshTimer = 0;
  let findCaretSaved = null;
  let findLayerEl = null;
  const FIND_HL = 'md2doc-find';
  const FIND_HL_CUR = 'md2doc-find-current';
  // Text under these is chrome or a drawing, not document text.
  const FIND_SKIP = 'button, svg, textarea, input, select, script, style, template, .katex, ' +
    '.ed-handle-menu, .ed-controls, .ed-code-chips, [aria-hidden="true"]';
  const FIND_HOSTS = 'td, th, li, p, pre, h1, h2, h3, h4, h5, h6, blockquote, figcaption, summary, dt, dd';

  function findBlockEls() {
    return Array.prototype.slice.call(contentEl.querySelectorAll('.ed-block[data-block-id]'))
      .filter((el) => !el.parentElement.closest('.ed-block[data-block-id]'));
  }
  // The block's text as drawn, plus where each piece of it lives.
  function findDomText(blockEl) {
    const segs = [];
    let text = '';
    let prevHost;
    const walker = document.createTreeWalker(blockEl, NodeFilter.SHOW_TEXT, {
      acceptNode(n) {
        const p = n.parentElement;
        return p && !p.closest(FIND_SKIP) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const host = n.parentElement.closest(FIND_HOSTS);
      if (prevHost !== undefined && host !== prevHost && text && text.charAt(text.length - 1) !== '\n') text += '\n';
      prevHost = host;
      segs.push({ node: n, start: text.length });
      text += n.nodeValue;
    }
    return { text, segs };
  }
  function findDomPoint(dom, pos, atEnd) {
    for (let i = dom.segs.length - 1; i >= 0; i--) {
      const s = dom.segs[i];
      if (pos > s.start || (pos === s.start && !atEnd)) {
        const off = Math.min(pos - s.start, s.node.nodeValue.length);
        return { node: s.node, offset: off };
      }
    }
    return null;
  }
  function findQuery() {
    const input = pageState.findBarEl && pageState.findBarEl.querySelector('.ed-find-input');
    return input ? input.value : '';
  }
  function computeFindMatches() {
    const q = findQuery();
    const out = [];
    if (!q || !findMd) return out;
    // v3.42.0: over the Markdown pane the text is the source itself.
    if (viewMode() !== 'page') {
      mdPane.text().split('\n').forEach((l, i) => findMd.findAll(l, q, findOpts).forEach((m) => {
        const range = mdPane.rangeAt(i + 1, m.start, m.end);
        if (range) out.push({ blockEl: null, line: i + 1, start: m.start, end: m.end, range, replaceable: true });
      }));
      return out;
    }
    for (const blockEl of findBlockEls()) {
      const id = Number(blockEl.getAttribute('data-block-id'));
      const rec = pageState.blocks.find((b) => b.id === id);
      if (!rec || rec.endLine < rec.startLine) continue;
      const src = pageState.lines.slice(rec.startLine - 1, rec.endLine).join('\n');
      const kind = findMd.kindOf(rec.type || blockEl.getAttribute('data-block-type'), src);
      if (kind === 'none') continue;
      const vis = findMd.visibleText(src, kind, pageState.lines);
      const ms = findMd.findAll(vis.text, q, findOpts);
      if (!ms.length) continue;
      let dms = null;
      let dom = null;
      if (kind !== 'diagram') {
        dom = findDomText(blockEl);
        dms = findMd.findAll(dom.text, q, findOpts);
      }
      const exact = !!dms && dms.length === ms.length;
      ms.forEach((m, k) => {
        let range = null;
        if (exact) {
          const a = findDomPoint(dom, dms[k].start, false);
          const b = findDomPoint(dom, dms[k].end, true);
          if (a && b) {
            range = document.createRange();
            range.setStart(a.node, a.offset);
            range.setEnd(b.node, b.offset);
          }
        }
        out.push({ blockEl, line: rec.startLine, start: m.start, end: m.end, range,
          replaceable: !!findMd.sourceRange(vis.map, m) });
      });
    }
    return out;
  }
  function findLayer() {
    if (!findLayerEl || !findLayerEl.isConnected) {
      findLayerEl = document.createElement('div');
      findLayerEl.className = 'ed-find-layer';
      findLayerEl.setAttribute('aria-hidden', 'true');
      document.body.appendChild(findLayerEl);
    }
    return findLayerEl;
  }
  function findBox(rect, cls) {
    const el = document.createElement('div');
    el.className = cls;
    el.style.left = (rect.left + window.scrollX) + 'px';
    el.style.top = (rect.top + window.scrollY) + 'px';
    el.style.width = rect.width + 'px';
    el.style.height = rect.height + 'px';
    findLayer().appendChild(el);
  }
  function findHighlightsSupported() {
    return !!(window.CSS && CSS.highlights && typeof window.Highlight === 'function');
  }
  function clearFindMarks() {
    if (findHighlightsSupported()) { CSS.highlights.delete(FIND_HL); CSS.highlights.delete(FIND_HL_CUR); }
    if (findLayerEl) findLayerEl.textContent = '';
  }
  function paintFindMarks() {
    clearFindMarks();
    const hl = findHighlightsSupported();
    const all = [];
    const cur = [];
    findMatches.forEach((m, i) => {
      const current = i === findCurrent;
      if (m.range) {
        if (hl) (current ? cur : all).push(m.range);
        else Array.prototype.forEach.call(m.range.getClientRects(), (r) => findBox(r, current ? 'ed-find-mark ed-find-mark-cur' : 'ed-find-mark'));
        // (The pane scrolls under the page, so a box over it would not follow.)
        if (current && m.blockEl) Array.prototype.forEach.call(m.range.getClientRects(), (r) => findBox(r, 'ed-find-cur'));
      } else {
        findBox(m.blockEl.getBoundingClientRect(), current ? 'ed-find-block ed-find-cur' : 'ed-find-block');
      }
    });
    if (hl) {
      CSS.highlights.set(FIND_HL, new window.Highlight(...all));
      CSS.highlights.set(FIND_HL_CUR, new window.Highlight(...cur));
    }
    paintFindCount();
  }
  function paintFindCount() {
    if (!pageState.findBarEl) return;
    const count = pageState.findBarEl.querySelector('.ed-find-count');
    const q = findQuery();
    const none = !!q && !findMatches.length;
    count.textContent = !q ? '' : none ? '沒有結果' : (findCurrent + 1) + ' / ' + findMatches.length;
    count.toggleAttribute('data-none', none);
    const cur = findMatches[findCurrent];
    pageState.findBarEl.querySelector('[data-ed-find="replace"]').disabled = !(cur && cur.replaceable);
    pageState.findBarEl.querySelector('[data-ed-find="replace-all"]').disabled = !findMatches.some((m) => m.replaceable);
    pageState.findBarEl.querySelector('[data-ed-find="prev"]').disabled = !findMatches.length;
    pageState.findBarEl.querySelector('[data-ed-find="next"]').disabled = !findMatches.length;
  }
  function findRectOf(m) {
    const rs = m.range ? m.range.getClientRects() : null;
    return rs && rs.length ? rs[0] : m.blockEl.getBoundingClientRect();
  }
  function revealFindCurrent() {
    const m = findMatches[findCurrent];
    if (!m) return;
    if (!m.blockEl) { mdPane.revealLine(m.line); return; }
    const r = findRectOf(m);
    const top = toolbarTopInset() + (pageState.findBarEl ? pageState.findBarEl.getBoundingClientRect().height + 16 : 0);
    if (r.top < top || r.bottom > window.innerHeight - 16) {
      window.scrollBy(0, r.top - Math.max(top, (window.innerHeight - r.height) / 2));
      paintFindMarks();
    }
  }
  // anchor: { line, pos } — the first match at or after it becomes current;
  // without one, the first match not above the toolbar.
  function runFind(anchor, reveal) {
    findMatches = computeFindMatches();
    findCurrent = -1;
    if (findMatches.length) {
      let i = -1;
      if (anchor) {
        i = findMatches.findIndex((m) => m.line > anchor.line || (m.line === anchor.line && m.start >= anchor.pos));
      } else {
        const floor = toolbarTopInset();
        i = findMatches.findIndex((m) => findRectOf(m).bottom >= floor);
      }
      findCurrent = i < 0 ? 0 : i;
    }
    paintFindMarks();
    if (reveal) revealFindCurrent();
  }
  function findAnchorOfCurrent() {
    const m = findMatches[findCurrent];
    return m ? { line: m.line, pos: m.start } : null;
  }
  function stepFind(delta) {
    if (!findMatches.length) return;
    findCurrent = ((findCurrent + delta) % findMatches.length + findMatches.length) % findMatches.length;
    paintFindMarks();
    revealFindCurrent();
  }
  function scheduleFindRefresh() {
    if (findRefreshTimer) clearTimeout(findRefreshTimer);
    findRefreshTimer = setTimeout(() => {
      findRefreshTimer = 0;
      if (pageState.findBarEl) runFind(findAnchorOfCurrent(), false);
    }, 150);
  }
  function buildFindBar() {
    const bar = document.createElement('div');
    bar.className = 'ed-find';
    bar.setAttribute('role', 'search');
    bar.setAttribute('aria-label', '尋找與取代');
    const row1 = document.createElement('div');
    row1.className = 'ed-find-row';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ed-find-input';
    input.placeholder = '尋找';
    input.setAttribute('aria-label', '尋找');
    input.spellcheck = false;
    const count = document.createElement('span');
    count.className = 'ed-find-count';
    count.setAttribute('aria-live', 'polite');
    row1.appendChild(input);
    row1.appendChild(count);
    const iconBtn = (key, icon, title, toggle) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-find-btn';
      b.setAttribute('data-ed-find', key);
      b.innerHTML = icons.svg(icon, 16);
      b.title = title;
      b.setAttribute('aria-label', title);
      if (toggle) b.setAttribute('aria-pressed', 'false');
      return b;
    };
    row1.appendChild(iconBtn('case', 'case-sensitive', '大小寫須相符', true));
    row1.appendChild(iconBtn('word', 'whole-word', '全字拼寫須相符', true));
    row1.appendChild(iconBtn('prev', 'arrow-up', '上一個 (Shift+Enter)'));
    row1.appendChild(iconBtn('next', 'arrow-down', '下一個 (Enter)'));
    row1.appendChild(iconBtn('close', 'x', '關閉'));
    const row2 = document.createElement('div');
    row2.className = 'ed-find-row';
    const rep = document.createElement('input');
    rep.type = 'text';
    rep.className = 'ed-find-replace';
    rep.placeholder = '取代為';
    rep.setAttribute('aria-label', '取代為');
    rep.spellcheck = false;
    row2.appendChild(rep);
    const textBtn = (key, label) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-find-text-btn';
      b.setAttribute('data-ed-find', key);
      b.textContent = label;
      return b;
    };
    row2.appendChild(textBtn('replace', '取代'));
    row2.appendChild(textBtn('replace-all', '全部取代'));
    bar.appendChild(row1);
    bar.appendChild(row2);
    // The buttons keep the focus in the field it was in.
    bar.addEventListener('mousedown', (e) => {
      if (e.target.closest('button')) e.preventDefault();
    });
    bar.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ed-find]');
      if (!b || b.disabled) return;
      const key = b.getAttribute('data-ed-find');
      if (key === 'case' || key === 'word') {
        const on = b.getAttribute('aria-pressed') !== 'true';
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        findOpts[key === 'case' ? 'caseSensitive' : 'wholeWord'] = on;
        runFind(findAnchorOfCurrent(), true);
      } else if (key === 'prev') stepFind(-1);
      else if (key === 'next') stepFind(1);
      else if (key === 'close') closeFindBar();
      else if (key === 'replace') findReplace(false).catch(showUnexpectedFailure);
      else if (key === 'replace-all') findReplace(true).catch(showUnexpectedFailure);
    });
    input.addEventListener('input', () => runFind(null, true));
    bar.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeFindBar();
      } else if (e.key === 'Enter' && e.target === input) {
        e.preventDefault();
        stepFind(e.shiftKey ? -1 : 1);
      } else if (e.key === 'Enter' && e.target === rep) {
        e.preventDefault();
        findReplace(false).catch(showUnexpectedFailure);
      }
      // Every key typed in the bar is the bar's: none reaches the document's
      // own shortcuts (Ctrl+Z / Ctrl+Y undo the field, not the document).
      if (!isSaveGesture(e) && !((e.ctrlKey || e.metaKey) && !e.altKey && /^[fFhH]$/.test(e.key))) e.stopPropagation();
    });
    return bar;
  }
  // field: 'find' | 'replace'
  async function openFindBar(field) {
    if (!findMd) return;
    if (!pageState.findBarEl) {
      exitToolbarKeynav();
      findCaretSaved = captureCaretForSave();
      // Seeded with a selection inside one block, as an editor's Ctrl+F is.
      const sel = window.getSelection();
      const seed = sel && sel.rangeCount && !sel.isCollapsed ? sel.toString() : '';
      pageState.findBarEl = buildFindBar();
      if (seed && seed.indexOf('\n') === -1 && seed.length <= 200) pageState.findBarEl.querySelector('.ed-find-input').value = seed;
      document.body.appendChild(pageState.findBarEl);
      findObserver = new MutationObserver(scheduleFindRefresh);
      findObserver.observe(contentEl, { childList: true, subtree: true, characterData: true });
      if (typeof ResizeObserver === 'function') {
        findResizeObserver = new ResizeObserver(() => { if (pageState.findBarEl) paintFindMarks(); });
        findResizeObserver.observe(contentEl);
      }
      window.addEventListener('resize', paintFindMarksIfOpen);
      runFind(null, true);
      updateToolbar();
    }
    const el = pageState.findBarEl.querySelector(field === 'replace' ? '.ed-find-replace' : '.ed-find-input');
    el.focus();
    el.select();
  }
  function paintFindMarksIfOpen() { if (pageState.findBarEl) paintFindMarks(); }
  function closeFindBar() {
    if (!pageState.findBarEl) return;
    const hadFocus = pageState.findBarEl.contains(document.activeElement);
    pageState.findBarEl.remove();
    pageState.findBarEl = null;
    if (findObserver) { findObserver.disconnect(); findObserver = null; }
    if (findResizeObserver) { findResizeObserver.disconnect(); findResizeObserver = null; }
    if (findRefreshTimer) { clearTimeout(findRefreshTimer); findRefreshTimer = 0; }
    window.removeEventListener('resize', paintFindMarksIfOpen);
    const cur = findMatches[findCurrent];
    findMatches = [];
    findCurrent = -1;
    clearFindMarks();
    if (findLayerEl) { findLayerEl.remove(); findLayerEl = null; }
    const saved = findCaretSaved;
    findCaretSaved = null;
    if (hadFocus) {
      document.activeElement.blur && document.activeElement.blur();
      // v3.42.0: over the Markdown pane, onto the match, as an editor does.
      if (viewMode() === 'page') restoreCaretForSave(saved);
      else if (cur && !cur.blockEl) mdPane.select(cur.line, cur.start, cur.end);
      else mdPane.focus();
    }
    updateToolbar();
  }
  function toggleFindBar() {
    if (pageState.findBarEl) { closeFindBar(); return undefined; }
    return openFindBar('find');
  }
  // One 取代 (the current match) or 全部取代. Whatever is open is resolved
  // first, then the matches are taken again from `lines`: a replacement is
  // written only from the line model, as one commitRangeEdit (one undo step)
  // over the lines from the first block it touches to the last.
  async function findReplace(all) {
    if (!pageState.findBarEl || !findMd) return;
    if (reconcileBlocksCommits() && !(await screenMatchesLines())) return;
    if (pageState.pendingStructure && !(await retryPendingStructure())) return;
    const focusEl = document.activeElement;
    const anchor = findAnchorOfCurrent();
    if (!(await switchAwayFrom())) return;
    if (!commitsSettled()) await settleCommits();
    if (!pageState.findBarEl) return;
    findMatches = computeFindMatches();
    if (!all) {
      findCurrent = anchor ? findMatches.findIndex((m) => m.line === anchor.line && m.start === anchor.pos) : -1;
      if (findCurrent < 0) { runFind(anchor, true); return; }
    }
    const replacement = pageState.findBarEl.querySelector('.ed-find-replace').value;
    const pick = all ? findMatches : [findMatches[findCurrent]];
    if (viewMode() !== 'page') {
      const src = pageState.lines.slice();
      pick.slice().reverse().forEach((m) => { src[m.line - 1] = src[m.line - 1].slice(0, m.start) + replacement + src[m.line - 1].slice(m.end); });
      const done = await commitMdText(src.join('\n'));
      finishFindReplace(all, done, pick.length, anchor, replacement, focusEl);
      return;
    }
    const byLine = new Map();
    for (const m of pick) {
      if (!m.replaceable) continue;
      if (!byLine.has(m.line)) byLine.set(m.line, []);
      byLine.get(m.line).push(m);
    }
    const next = pageState.lines.slice();
    let first = Infinity;
    let last = -Infinity;
    let replaced = 0;
    for (const [line, ms] of byLine) {
      const rec = pageState.blocks.find((b) => b.startLine === line);
      if (!rec) continue;
      const src = pageState.lines.slice(rec.startLine - 1, rec.endLine).join('\n');
      const vis = findMd.visibleText(src, findMd.kindOf(rec.type, src), pageState.lines);
      const out = findMd.replaceMatches(src, vis.map, ms.map((m) => ({ start: m.start, end: m.end })), replacement);
      if (!out.replaced) continue;
      const outLines = out.src.split('\n');
      if (outLines.length !== rec.endLine - rec.startLine + 1) continue;
      next.splice(rec.startLine - 1, outLines.length, ...outLines);
      first = Math.min(first, rec.startLine);
      last = Math.max(last, rec.endLine);
      replaced += out.replaced;
    }
    let ok = true;
    if (replaced) {
      const result = commitRangeEdit({ lines: pageState.lines, blocks: pageState.blocks, stack }, first, last,
        next.slice(first - 1, last).join('\n'), { verbatim: true });
      if (result.op !== null) {
        const prevLines = pageState.lines;
        pageState.lines = result.lines;
        const editRange = { startLine: Math.min(result.op.startLine, result.op.endLine + 1),
          endLine: Math.max(result.op.startLine - 1, result.op.endLine),
          delta: result.op.after.length - result.op.before.length };
        ok = await safeRerenderAll(editRange);
        if (!ok) pageState.lines = rollbackFailedRender({ lines: pageState.lines, stack }, result, prevLines);
        else setDirty();
      }
    }
    finishFindReplace(all, ok, replaced, anchor, replacement, focusEl);
  }
  function finishFindReplace(all, ok, replaced, anchor, replacement, focusEl) {
    if (!pageState.findBarEl) return;
    runFind(all ? null : (anchor ? { line: anchor.line, pos: anchor.pos + replacement.length } : null), !all);
    if (focusEl && pageState.findBarEl.contains(focusEl)) focusEl.focus();
    if (all && ok) {
      // v3.24.1's multi-button notice: one action, 「復原」, the same one step back.
      showBanner('已取代 ' + replaced + ' 處',
        replaced ? [{ label: '復原', onClick: () => { settledHistoryStep(undo).catch(showUnexpectedFailure); } }] : [],
        null, 'notice');
    }
  }

  return {
    findMd, runFind, scheduleFindRefresh, openFindBar, closeFindBar, toggleFindBar,
  };
}

return { create };

});
