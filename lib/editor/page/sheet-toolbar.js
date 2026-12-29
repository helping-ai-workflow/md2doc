'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageSheetToolbar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageSheetToolbar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 「分頁」: which page of a draw.io / Visio file a drawing shows, and the menu that
// writes another one into the reference.
//
// State read: gutterMenuBlockEl, blockSelection.
// State written: nothing.
// Gives: sheetTb, sheetTbBlock, hideSheetToolbar, reconcileSheetToolbar, openSheetMenuByKeyboard.
function create(page) {
  const {
    pageState, inlineMd, icons, showError, showUnexpectedFailure, blockElAtLine, applySelectionClasses,
    setBlockSelection, blockRecOf, blockSourceOf, captureBlockIdentity, DROPPED_GESTURE_MESSAGE,
    toolbarTopInset, waveEditorIsModal, IMGTB_INSET_PX, IMGTB_HIDE_MS, applyImageEdit,
  } = page;

  // ── v3.42.0: 「分頁」 on a draw.io / Visio drawing ─────────────────────
  //
  // A paragraph that is one drawing of a file with two pages or more shows, in
  // the image toolbar's place and look, which page the reference names; its
  // menu writes another one after the `#` (or none: every page, the reader
  // switches). A reference to a page the file no longer has says so, whatever
  // the number of pages. The pages come from the bake (data-ed-sheets,
  // lib/md2doc.js). `.ed-imgtb` too, so every rule about presses on the image
  // toolbar covers this one.
  const sheetTb = document.createElement('div');
  sheetTb.className = 'ed-imgtb ed-sheettb';
  sheetTb.hidden = true;
  const sheetTbBtn = document.createElement('button');
  sheetTbBtn.type = 'button';
  sheetTbBtn.className = 'ed-imgtb-btn';
  sheetTbBtn.tabIndex = -1;
  sheetTbBtn.setAttribute('aria-haspopup', 'menu');
  sheetTb.appendChild(sheetTbBtn);
  const sheetMenu = document.createElement('div');
  sheetMenu.className = 'ed-sheettb-menu';
  sheetMenu.hidden = true;
  sheetMenu.setAttribute('role', 'menu');
  sheetMenu.setAttribute('aria-label', '分頁');
  sheetTb.appendChild(sheetMenu);
  document.body.appendChild(sheetTb);
  let sheetTbBlock = null;
  let sheetTbHideTimer = null;
  let sheetTbKeyboard = false;   // opened by Enter on the selected drawing

  // { box, names, refs, at, dest } of a drawing block that has pages to pick, or null.
  function sheetsOf(blockEl) {
    if (!blockEl || !blockEl.isConnected || !inlineMd || blockEl.getAttribute('data-block-type') !== 'paragraph') return null;
    const rec = blockRecOf(blockEl);
    const parsed = rec && rec.endLine >= rec.startLine ? inlineMd.parseImageParagraph(blockSourceOf(rec)) : null;
    const boxes = parsed ? blockEl.querySelectorAll('.drawio[data-ed-sheets]') : [];
    if (boxes.length !== 1) return null;
    let s;
    try {
      s = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(boxes[0].getAttribute('data-ed-sheets')), (c) => c.charCodeAt(0))));
    } catch (e) { return null; }
    if (s.names.length < 2 && s.at !== -2) return null;
    return { box: boxes[0], names: s.names, refs: s.refs, at: s.at, dest: parsed.dest };
  }
  function sheetLabel(s, i) {
    const n = s.names[i];
    if (!n) return '第 ' + (i + 1) + ' 頁';
    return Number(s.refs[i]) === i + 1 && n !== s.refs[i] ? n + '（第 ' + (i + 1) + ' 頁）' : n;
  }
  function cancelSheetToolbarHide() { clearTimeout(sheetTbHideTimer); sheetTbHideTimer = null; }
  function scheduleSheetToolbarHide() {
    if (sheetTb.hidden || !sheetMenu.hidden || sheetTbHideTimer !== null) return;
    sheetTbHideTimer = setTimeout(hideSheetToolbar, IMGTB_HIDE_MS);
  }
  function hideSheetToolbar() {
    cancelSheetToolbarHide();
    const back = sheetTbKeyboard && sheetTb.contains(document.activeElement);
    sheetTbBlock = null;
    sheetTbKeyboard = false;
    closeSheetMenu();
    sheetTb.hidden = true;
    if (back && pageState.blockSelection) applySelectionClasses();
  }
  function reconcileSheetToolbar() {
    if (sheetTbBlock !== null && !sheetTbBlock.isConnected) hideSheetToolbar();
  }
  function closeSheetMenu() {
    sheetMenu.hidden = true;
    sheetTbBtn.setAttribute('aria-expanded', 'false');
  }
  // Its place, 8 px inside the drawing's block: false when that is off screen.
  function showSheetToolbarFor(blockEl) {
    const s = waveEditorIsModal() || pageState.gutterMenuBlockEl !== null ? null : sheetsOf(blockEl);
    if (!s) { scheduleSheetToolbarHide(); return false; }
    cancelSheetToolbarHide();
    if (sheetTbBlock === blockEl && !sheetTb.hidden) return true;
    if (sheetToolbarTop(s.box) === null) { hideSheetToolbar(); return false; }
    closeSheetMenu();
    sheetTbBlock = blockEl;
    const frag = decodeSheetRef(s.dest.slice(s.dest.indexOf('#') + 1));
    const text = s.at === -2 ? '找不到分頁「' + frag + '」' : '分頁：' + (s.at === -1 ? '全部' : sheetLabel(s, s.at));
    const label = document.createElement('span');
    label.textContent = text;
    sheetTbBtn.replaceChildren(label);
    sheetTbBtn.insertAdjacentHTML('beforeend', icons.svg('chevron-down', 14));
    sheetTbBtn.toggleAttribute('data-missing', s.at === -2);
    sheetTbBtn.title = text;
    sheetTb.hidden = false;
    placeSheetToolbar(s.box);
    return true;
  }
  // Its top on the screen, or null where no part of the drawing can carry it.
  function sheetToolbarTop(box) {
    const r = box.getBoundingClientRect();
    const top = Math.max(r.top + IMGTB_INSET_PX, toolbarTopInset() + 4);
    return top > r.bottom - 4 || top > document.documentElement.clientHeight ? null : top;
  }
  function placeSheetToolbar(box) {
    sheetTb.style.top = Math.round(sheetToolbarTop(box)) + 'px';
    sheetTb.style.left = Math.round(Math.max(4, Math.min(box.getBoundingClientRect().left + IMGTB_INSET_PX,
      document.documentElement.clientWidth - sheetTb.offsetWidth - 4))) + 'px';
  }
  // A scroll or a resize hides it, but one that has the keys follows its
  // drawing: opening it by Enter scrolls the drawing in, and that scroll's
  // event comes after the menu is up.
  function moveOrHideSheetToolbar() {
    if (sheetTb.hidden) return;
    const s = sheetTbKeyboard ? sheetsOf(sheetTbBlock) : null;
    if (!s || sheetToolbarTop(s.box) === null) { hideSheetToolbar(); return; }
    placeSheetToolbar(s.box);
    placeSheetMenu();
  }
  function decodeSheetRef(f) {
    try { return decodeURIComponent(f); } catch (e) { return f; }
  }
  function openSheetMenu() {
    const s = sheetsOf(sheetTbBlock);
    if (!s) { hideSheetToolbar(); return; }
    cancelSheetToolbarHide();
    const row = (i) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-sheettb-item';
      b.setAttribute('role', 'menuitemradio');
      b.setAttribute('aria-checked', String(i === s.at));
      b.tabIndex = -1;
      const t = document.createElement('span');
      t.textContent = i < 0 ? '全部分頁' : sheetLabel(s, i);
      b.appendChild(t);
      if (i === s.at) b.insertAdjacentHTML('beforeend', icons.svg('check', 15));
      b.addEventListener('click', (e) => { e.stopPropagation(); pickSheet(i < 0 ? '' : s.refs[i]).catch(showUnexpectedFailure); });
      return b;
    };
    sheetMenu.replaceChildren(row(-1), document.createElement('hr'), ...s.names.map((n, i) => row(i)));
    sheetMenu.hidden = false;
    sheetTbBtn.setAttribute('aria-expanded', 'true');
    placeSheetMenu();
  }
  function placeSheetMenu() {
    // Under the button, over it where there is more room; never off the screen.
    const at = sheetTb.getBoundingClientRect();
    const below = window.innerHeight - at.bottom - 14;
    const above = at.top - toolbarTopInset() - 10;
    const up = sheetMenu.scrollHeight > below && above > below;
    sheetMenu.style.top = up ? 'auto' : '';
    sheetMenu.style.bottom = up ? 'calc(100% + 6px)' : '';
    sheetMenu.style.maxHeight = Math.max(80, up ? above : below) + 'px';
    sheetMenu.style.left = Math.min(0, document.documentElement.clientWidth - 4 - at.left - sheetMenu.offsetWidth) + 'px';
  }
  // The destination is written in < > where it holds a space or a bracket.
  async function pickSheet(ref) {
    const blk = sheetTbBlock;
    const s = sheetsOf(blk);
    const keyboard = sheetTbKeyboard;
    const sel = keyboard && pageState.blockSelection ? { anchorLine: pageState.blockSelection.anchorLine, focusLine: pageState.blockSelection.focusLine } : null;
    hideSheetToolbar();
    if (!s) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    const hash = s.dest.indexOf('#');
    const dest = (hash === -1 ? s.dest : s.dest.slice(0, hash)) + (ref ? '#' + ref : '');
    const line = blockRecOf(blk).startLine;
    const done = await applyImageEdit(blk, captureBlockIdentity(blk), { dest: /[\s()\\]/.test(dest) ? '<' + dest + '>' : dest });
    if (sel) { setBlockSelection(sel); return; }
    // The button comes back saying the new page (WebKit does not update :hover
    // under a pointer that has not moved, so it is not asked).
    if (done) showSheetToolbarFor(blockElAtLine(line));
  }
  function openSheetMenuByKeyboard(blockEl) {
    if (!sheetsOf(blockEl)) return false;
    try { blockEl.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignored */ }
    hideSheetToolbar();
    if (!showSheetToolbarFor(blockEl)) return false;
    openSheetMenu();
    sheetTbKeyboard = true;
    (sheetMenu.querySelector('[aria-checked="true"]') || sheetMenu.firstElementChild).focus({ preventScroll: true });
    return true;
  }
  sheetTbBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (sheetMenu.hidden) openSheetMenu(); else closeSheetMenu();
  });
  sheetTb.addEventListener('mousedown', (e) => { e.preventDefault(); });
  // While the menu is up it has the keys. Opened by the mouse it takes no focus
  // (an open edit stays open): Esc closes it, any other key closes it and goes on.
  window.addEventListener('keydown', (e) => {
    if (sheetMenu.hidden || e.isComposing) return;
    if (!sheetTbKeyboard) {
      if (/^(Control|Shift|Alt|Meta)$/.test(e.key)) return;
      closeSheetMenu();
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (e.ctrlKey || e.metaKey) return;
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); hideSheetToolbar(); return; }
    const items = [].slice.call(sheetMenu.querySelectorAll('.ed-sheettb-item'));
    const at = items.indexOf(document.activeElement);
    const to = e.key === 'ArrowDown' ? (at + 1) % items.length : e.key === 'ArrowUp' ? (at - 1 + items.length) % items.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    items[to].focus();
  }, true);
  sheetTb.addEventListener('focusout', () => {
    if (sheetTbKeyboard) setTimeout(() => { if (sheetTbKeyboard && !sheetTb.contains(document.activeElement)) hideSheetToolbar(); }, 0);
  });
  document.addEventListener('pointerdown', (e) => { if (!sheetMenu.hidden && !sheetTb.contains(e.target)) hideSheetToolbar(); }, true);
  document.addEventListener('mouseover', (ev) => {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function' || !sheetMenu.hidden) return;
    if (sheetTb.contains(t)) { cancelSheetToolbarHide(); return; }
    const blk = t.closest('.ed-cap-slot') ? null : t.closest('.ed-block[data-block-type="paragraph"]');
    if (blk && blk.querySelector('.drawio[data-ed-sheets]')) showSheetToolbarFor(blk); else scheduleSheetToolbarHide();
  }, true);
  document.documentElement.addEventListener('mouseleave', scheduleSheetToolbarHide);
  document.addEventListener('scroll', (ev) => { if (!sheetTb.contains(ev.target)) moveOrHideSheetToolbar(); }, { passive: true, capture: true });
  window.addEventListener('resize', moveOrHideSheetToolbar);

  return {
    sheetTb, hideSheetToolbar, reconcileSheetToolbar, openSheetMenuByKeyboard,
    get sheetTbBlock() { return sheetTbBlock; },
  };
}

return { create };

});
