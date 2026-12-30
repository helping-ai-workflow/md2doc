'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCodeChips` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCodeChips = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The two chips over a fenced code block: its language, with the menu that changes it, and copy.
//
// Render state: blocksCommits, reconcileEpoch.
// State read: activeEditor, codeEditState.
// State written: nothing.
// Gives: codeChipIcon, codeEditIsOpen, hideCodeChips, showCodeChipsUnderPointer, showCodeChipsFor,
//   reconcileCodeChips, codeChipsBlock, codeLangMenu.
function create(page) {
  const {
    pageState, renderState, icons, switchAwayFrom, showError, codeEditLib,
    isFencedCodeBlock, liveCodeEdit, codeEditText, codeEditSel, placeCodeEditSelection,
    editCodeInPlace, DROPPED_GESTURE_MESSAGE, SLASH_GAP_PX, SLASH_EDGE_PX, codeBlockRange,
    captureBlockIdentity, commitsSettled, settleCommits, blockReadsAsDrawn, refindBlock,
    toolbarTopInset, waveEditorIsModal,
  } = page;

  // ── v3.17.0 T3: the language chip and the copy chip (D7–D9, R40) ───────
  //
  // One singleton on document.body, never inside .content (anything in there
  // can end up in the readbacks, the wave button's reason): fixed at the
  // top-right of the fenced code block the pointer is over, or of the one
  // being edited. Every press calls preventDefault() on mousedown, so the
  // edit keeps focus; only the language filter input takes it. A chip click
  // on a block that is not being edited opens the edit first (focus, caret at
  // 0), then the menu (R40); picking commits the text and the language as
  // one op through codeEditState.commitWithLang().
  const CODE_CHIP_INSET_PX = 6;
  const CODE_COPY_RESET_MS = 2000;
  const codeChips = document.createElement('div');
  codeChips.className = 'ed-code-chips';
  codeChips.hidden = true;
  const codeLangBtn = document.createElement('button');
  codeLangBtn.type = 'button';
  codeLangBtn.className = 'ed-code-chip ed-code-lang';
  codeLangBtn.title = '程式碼語言';
  codeLangBtn.setAttribute('aria-haspopup', 'listbox');
  codeLangBtn.setAttribute('aria-expanded', 'false');
  const codeLangLabel = document.createElement('span');
  codeLangBtn.appendChild(codeLangLabel);
  const codeCopyBtn = document.createElement('button');
  codeCopyBtn.type = 'button';
  codeCopyBtn.className = 'ed-code-chip ed-code-copy';
  codeChips.appendChild(codeLangBtn);
  codeChips.appendChild(codeCopyBtn);
  document.body.appendChild(codeChips);
  function codeChipIcon(name) { return icons && icons.NAMES.indexOf(name) !== -1 ? icons.svg(name, 14) : ''; }
  const CODE_COPY_ICON = codeChipIcon('copy');
  const CODE_COPY_DONE = codeChipIcon('check') + '<span>已複製</span>';
  const CODE_COPY_KEYS = /Mac|iPhone|iPad/.test(navigator.platform || '') ? '請按 Cmd+C' : '請按 Ctrl+C';
  codeLangBtn.insertAdjacentHTML('beforeend', codeChipIcon('chevron-down'));
  let codeChipsBlock = null; // the .ed-block the chips are drawn for
  let codeLangMenu = null; // { el, input, list, s, sel, items, cursor }
  let codeCopyTimer = null;

  // Whether the in-place edit is open right now, with no side effect (unlike
  // liveCodeEdit(), which disposes a session whose host a render detached).
  function codeEditIsOpen() {
    const s = pageState.codeEditState;
    return !!s && pageState.activeEditor === s.editor && s.host.isConnected;
  }

  function resetCodeCopyChip() {
    clearTimeout(codeCopyTimer);
    codeCopyTimer = null;
    codeCopyBtn.classList.remove('is-copied');
    codeCopyBtn.innerHTML = CODE_COPY_ICON;
    codeCopyBtn.setAttribute('aria-label', '複製程式碼');
    codeCopyBtn.title = '複製程式碼';
  }
  resetCodeCopyChip();

  // The info string the chip shows for `blockEl`: the open edit's (a language
  // picked meanwhile counts), else the block's own fence line.
  function codeChipInfo(blockEl) {
    if (codeEditIsOpen() && pageState.codeEditState.blockEl === blockEl) return pageState.codeEditState.lang;
    const r = codeBlockRange(blockEl);
    const f = r ? codeEditLib.parseFence(r.src) : null;
    return f ? f.info : null;
  }

  function hideCodeChips() {
    closeCodeLangMenu({ refocus: false });
    if (codeChips.hidden && codeChipsBlock === null) return;
    codeChips.hidden = true;
    codeChipsBlock = null;
    resetCodeCopyChip();
  }

  // D9: top = max(toolbarTopInset() + 4, rect.top + 6), a 6px right inset
  // (the wave button's formula). `right` rather than `left`, so the copy
  // chip growing to say Copied does not move the right edge.
  function placeCodeChips() {
    const pre = codeChipsBlock && codeChipsBlock.firstElementChild;
    if (!pre) return false;
    const r = pre.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return false;
    const top = Math.max(toolbarTopInset() + 4, r.top + CODE_CHIP_INSET_PX);
    // Scrolled until the block's bottom is under the toolbar: nothing to draw on.
    if (top + codeChips.offsetHeight > r.bottom - 2 || r.top > window.innerHeight) return false;
    codeChips.style.top = Math.round(top) + 'px';
    codeChips.style.right = Math.max(4, document.documentElement.clientWidth - r.right + CODE_CHIP_INSET_PX) + 'px';
    return true;
  }

  // M6: hiding the chips when an edit ends leaves a pointer that stays over
  // the block without chips (mouseover only fires on an element change). Once
  // the DOM has settled, the block under the pointer gets them back.
  function showCodeChipsUnderPointer() {
    setTimeout(() => {
      if (codeEditIsOpen() || !codeChips.hidden) return;
      const hov = document.querySelectorAll(':hover');
      const t = hov.length ? hov[hov.length - 1] : null;
      const blk = t && t.closest ? (t.closest('.ed-qcode') || t.closest('.ed-block[data-block-type="code"]')) : null;
      if (blk) showCodeChipsFor(blk);
    }, 120);
  }

  function showCodeChipsFor(blockEl, force) {
    if (!codeEditLib || !blockEl || !blockEl.isConnected || waveEditorIsModal() ||
        !isFencedCodeBlock(blockEl) || blockEl.querySelector('.ed-raw')) { hideCodeChips(); return; }
    if (codeChipsBlock === blockEl && !codeChips.hidden && !force) return;
    const info = codeChipInfo(blockEl);
    if (info === null) { hideCodeChips(); return; }
    if (codeChipsBlock !== blockEl) resetCodeCopyChip();
    codeChipsBlock = blockEl;
    codeLangLabel.textContent = codeEditLib.langLabel(info);
    codeLangBtn.setAttribute('aria-label', '程式碼語言：' + codeLangLabel.textContent);
    codeChips.hidden = false;
    if (!placeCodeChips()) hideCodeChips();
  }

  // After a render: chips for a block that is gone go; the open edit's chips
  // follow it; a hovered block's chips refresh their label.
  function reconcileCodeChips() {
    if (codeLangMenu && !codeEditIsOpen()) closeCodeLangMenu({ refocus: false });
    if (codeChips.hidden) return;
    if (codeEditIsOpen()) { showCodeChipsFor(pageState.codeEditState.blockEl, true); return; }
    if (!codeChipsBlock || !codeChipsBlock.isConnected) hideCodeChips();
    else showCodeChipsFor(codeChipsBlock, true);
  }

  document.addEventListener('mouseover', (ev) => {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function' || waveEditorIsModal()) return;
    if (t.closest('.ed-code-chips, .ed-code-langmenu')) return;
    if (codeEditIsOpen()) return; // the edit owns the chips
    const blk = t.closest('.ed-qcode') || t.closest('.ed-block[data-block-type="code"]');
    if (blk) showCodeChipsFor(blk); else hideCodeChips();
  }, true);
  // Scroll: the chips are at viewport coordinates, so they follow the open
  // edit and go otherwise. The menu closes (the "/" menu's rule) except for
  // its own list scrolling.
  document.addEventListener('scroll', (e) => {
    if (codeChips.hidden) return;
    const t = e.target;
    if (t && t.nodeType === 1 && t.closest && t.closest('.ed-code-langmenu')) return;
    // The block's own sideways scroll moves nothing the chips sit on.
    if (t && t.nodeType === 1 && codeChipsBlock && codeChipsBlock.contains(t)) return;
    if (codeEditIsOpen()) {
      if (codeLangMenu) closeCodeLangMenu({ refocus: true });
      showCodeChipsFor(pageState.codeEditState.blockEl, true);
    } else hideCodeChips();
  }, { passive: true, capture: true });
  window.addEventListener('resize', () => {
    if (codeChips.hidden) return;
    if (!placeCodeChips()) hideCodeChips();
  });

  // Presses on the chips and the menu never move focus: the edit keeps it.
  // The filter input is the one thing that takes it.
  codeChips.addEventListener('mousedown', (e) => { e.preventDefault(); });

  // ── copy (D8) ──
  function showCodeCopyResult(ok) {
    setTimeout(() => drawCodeCopyResult(ok), 0);
  }
  function drawCodeCopyResult(ok) {
    clearTimeout(codeCopyTimer);
    codeCopyBtn.classList.toggle('is-copied', ok);
    codeCopyBtn.innerHTML = ok ? CODE_COPY_DONE : '<span>' + CODE_COPY_KEYS + '</span>';
    codeCopyBtn.setAttribute('aria-label', ok ? '已複製' : CODE_COPY_KEYS);
    codeCopyBtn.title = ok ? '已複製' : CODE_COPY_KEYS;
    codeCopyTimer = setTimeout(resetCodeCopyChip, CODE_COPY_RESET_MS);
    if (codeChipsBlock) placeCodeChips();
  }
  // The code the copy chip hands over: the edit's current text (typing that
  // is not committed yet included), else the block's own body.
  function codeChipText(blockEl) {
    if (codeEditIsOpen() && pageState.codeEditState.blockEl === blockEl) return codeEditText(pageState.codeEditState);
    const r = codeBlockRange(blockEl);
    const f = r ? codeEditLib.parseFence(r.src) : null;
    return f ? f.body.join('\n') : null;
  }
  function copyCodeFromChip() {
    const blockEl = codeChipsBlock;
    if (!blockEl || !blockEl.isConnected) { hideCodeChips(); return; }
    const text = codeChipText(blockEl);
    if (text === null) return;
    // Refused: select the whole code and say which keys to press.
    function bySelection() {
      const s = codeEditIsOpen() && pageState.codeEditState.blockEl === blockEl ? pageState.codeEditState : null;
      let ok = false;
      if (s) placeCodeEditSelection(s, 0, codeEditText(s).length);
      else {
        const code = blockEl.querySelector('pre > code');
        if (code) {
          const range = document.createRange();
          range.selectNodeContents(code);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      if (ok) window.getSelection().removeAllRanges();
      showCodeCopyResult(ok);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showCodeCopyResult(true), bySelection);
    } else bySelection();
  }
  // The result is drawn from a timer (showCodeCopyResult), never inside the
  // click's dispatch: swapping the chip's children there would detach the
  // click's target before it bubbles, and the click router would read it as a
  // click outside every block.
  codeCopyBtn.addEventListener('click', copyCodeFromChip);

  // ── language menu (D7) ──
  // The CODE_LANGS entry id an info string resolves to ('' for none), or null
  // for a word the table does not know.
  function codeLangIdOf(info) {
    const word = codeEditLib.langWord(info).toLowerCase(); // v3.17.2 A2: an attribute is no language
    if (!word) return '';
    const hit = codeEditLib.CODE_LANGS.find((l) => (l.id && l.id === word) || l.aliases.indexOf(word) !== -1);
    return hit ? hit.id : null;
  }
  function markCodeLangCursor(m) {
    const cur = m.items[m.cursor];
    m.list.querySelectorAll('.ed-code-langitem').forEach((b) => {
      const on = !!cur && b.getAttribute('data-ed-lang-id') === cur.id;
      if (on) {
        b.setAttribute('data-ed-lang-cursor', '');
        m.input.setAttribute('aria-activedescendant', b.id);
        b.scrollIntoView({ block: 'nearest' });
      } else b.removeAttribute('data-ed-lang-cursor');
    });
  }
  function renderCodeLangItems(m) {
    m.items = codeEditLib.filterLangs(m.input.value);
    const current = codeLangIdOf(m.s.lang);
    const at = m.items.findIndex((l) => l.id === current);
    m.cursor = at === -1 || m.input.value.trim() !== '' ? 0 : at;
    m.list.textContent = '';
    if (!m.items.length) {
      const none = document.createElement('div');
      none.className = 'ed-code-langempty';
      none.textContent = '沒有符合的語言';
      m.list.appendChild(none);
      // v3.17.0 T10 (R54c): no option is current, so the input points at none.
      m.input.removeAttribute('aria-activedescendant');
      return;
    }
    m.items.forEach((l) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-code-langitem';
      b.setAttribute('role', 'option');
      b.setAttribute('tabindex', '-1');
      b.setAttribute('data-ed-lang-id', l.id);
      b.id = 'ed-code-lang-' + (l.id || 'text');
      b.setAttribute('aria-selected', l.id === current ? 'true' : 'false');
      const label = document.createElement('span');
      label.textContent = l.label;
      b.appendChild(label);
      if (l.id === current) b.insertAdjacentHTML('beforeend', codeChipIcon('check'));
      b.addEventListener('click', () => { pickCodeLang(m, l.id); });
      m.list.appendChild(b);
    });
    markCodeLangCursor(m);
  }
  function placeCodeLangMenu(m) {
    const b = codeLangBtn.getBoundingClientRect();
    const w = m.el.offsetWidth;
    const h = m.el.offsetHeight;
    const vw = document.documentElement.clientWidth || window.innerWidth;
    let left = Math.min(b.left, vw - w - SLASH_EDGE_PX);
    left = Math.max(SLASH_EDGE_PX, left);
    let top = b.bottom + SLASH_GAP_PX;
    if (top + h > window.innerHeight - SLASH_GAP_PX) {
      top = Math.max(toolbarTopInset() + SLASH_GAP_PX, b.top - SLASH_GAP_PX - h);
    }
    m.el.style.left = Math.round(left) + 'px';
    m.el.style.top = Math.round(top) + 'px';
  }
  function openCodeLangMenu(s) {
    closeCodeLangMenu({ refocus: false });
    const el = document.createElement('div');
    el.className = 'ed-code-langmenu';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ed-code-langfilter';
    input.placeholder = '篩選語言';
    input.setAttribute('aria-label', '篩選語言');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', 'ed-code-langlist');
    input.setAttribute('autocomplete', 'off');
    input.spellcheck = false;
    const list = document.createElement('div');
    list.className = 'ed-code-langlist';
    list.setAttribute('role', 'listbox');
    list.id = 'ed-code-langlist';
    el.appendChild(input);
    el.appendChild(list);
    // The caret is read BEFORE focus moves to the filter: a pick puts it back.
    const m = { el, input, list, s, sel: codeEditSel(s), items: [], cursor: 0 };
    codeLangMenu = m;
    document.body.appendChild(el);
    codeLangBtn.setAttribute('aria-expanded', 'true');
    el.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
    input.addEventListener('input', () => { renderCodeLangItems(m); });
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      const k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        if (m.items.length) {
          m.cursor = (m.cursor + (k === 'ArrowDown' ? 1 : -1) + m.items.length) % m.items.length;
          markCodeLangCursor(m);
        }
      } else if (k === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        const it = m.items[m.cursor];
        if (it) pickCodeLang(m, it.id);
      } else if (k === 'Escape' || k === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        closeCodeLangMenu({ refocus: true });
      }
    });
    renderCodeLangItems(m);
    placeCodeLangMenu(m);
    input.focus({ preventScroll: true });
  }
  // `refocus`: give the edit its focus and caret back (a close that keeps
  // editing); false when the caller is about to move focus itself.
  function closeCodeLangMenu(o) {
    const m = codeLangMenu;
    if (!m) return;
    codeLangMenu = null;
    codeLangBtn.setAttribute('aria-expanded', 'false');
    if (m.el.parentNode) m.el.parentNode.removeChild(m.el);
    if (o && o.refocus && codeEditIsOpen() && pageState.codeEditState === m.s) {
      m.s.host.focus({ preventScroll: true });
      if (m.sel) placeCodeEditSelection(m.s, m.sel[0], m.sel[1]);
    }
  }
  // The text and the new language as one op; the edit opens again at the same
  // caret (commitWithLang). The menu is closed first, with the caret put
  // back, so the commit reads the selection the user left.
  async function pickCodeLang(m, lang) {
    const s = m.s;
    closeCodeLangMenu({ refocus: false });
    if (!codeEditIsOpen() || pageState.codeEditState !== s) return;
    if (m.sel) placeCodeEditSelection(s, m.sel[0], m.sel[1]);
    await s.commitWithLang(lang);
  }
  codeLangBtn.addEventListener('click', async () => {
    if (codeLangMenu) { closeCodeLangMenu({ refocus: true }); return; }
    let blk = codeChipsBlock;
    if (!blk || !blk.isConnected) { hideCodeChips(); return; }
    // R40: a block that is not being edited opens the edit first. Whatever
    // else is open (a paragraph typed in a moment ago) is resolved BEFORE, and
    // its render may replace this block: it is found again by content, only
    // when it is the one block with that source (R104, as the click router
    // does), else the gesture is dropped with the notice.
    // v3.17.0 T9a (R54a): and the router's other two guards, for the same
    // reason (R102, I-R1): a reconciliation that moved since the click, or
    // one owed while the block's lines on screen are not its lines in
    // `lines`, would seed the edit from the wrong lines. Refused instead.
    if (!(codeEditIsOpen() && pageState.codeEditState.blockEl === blk)) {
      const epochAtClick = renderState.reconcileEpoch;
      const identity = commitsSettled() && !renderState.blocksCommits ? captureBlockIdentity(blk) : null;
      if (!(await switchAwayFrom())) return;
      await settleCommits();
      blk = refindBlock(blk, identity);
      if (!blk || renderState.reconcileEpoch !== epochAtClick || (renderState.blocksCommits && !blockReadsAsDrawn(blk))) {
        showError(DROPPED_GESTURE_MESSAGE, null, null);
        return;
      }
      if (!(await editCodeInPlace(blk, { offset: 0 }))) return;
    }
    const s = liveCodeEdit();
    if (s && !codeLangMenu) openCodeLangMenu(s);
  });
  // A press anywhere else puts the menu away (focus goes where the press
  // sends it; the click router then resolves the edit as usual).
  document.addEventListener('mousedown', (e) => {
    if (!codeLangMenu) return;
    const t = e.target;
    if (t && t.closest && t.closest('.ed-code-langmenu, .ed-code-chips')) return;
    closeCodeLangMenu({ refocus: false });
  }, true);

  return {
    codeChipIcon, codeEditIsOpen, hideCodeChips, showCodeChipsUnderPointer, showCodeChipsFor,
    reconcileCodeChips,
    get codeChipsBlock() { return codeChipsBlock; },
    get codeLangMenu() { return codeLangMenu; },
  };
}

return { create };

});
