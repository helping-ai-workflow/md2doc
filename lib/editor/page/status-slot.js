'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageStatusSlot` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageStatusSlot = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The right-hand end of the toolbar: the file's name, and whether the file on disk holds what
// the page shows. page/captions.js puts its count in front of them.
//
// State read: toolbarEl, toolbarBtns.
// State written: nothing.
// Gives: escapeAttrText, fitFileName, SAVE_KEY_HINT, paintSaveStatus.
// Pure: text as it stands inside an attribute in double quotes, or between two tags.
function escapeAttrText(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function create(page) {
  const {
    pageState, ED, icons, holdStatusForExport, capStatusMarkup,
  } = page;

  // ── v3.27.0 (2): the file name in the status slot ──────────────────────
  // `<span class="ed-fname" title="{full path}">spec.md</span>·` ahead of the
  // save state. paintSaveStatus() rewrites the slot, so the two spans are
  // markup it puts back each time. The name is the one control-like thing in
  // the slot (its tooltip needs a hover, so it alone takes pointer events,
  // lib/md2doc.js); fitFileName() keeps it off the buttons: it is narrowed to
  // the room between the row's last button and the state, and hidden when
  // that is under FNAME_MIN_PX or the row scrolls. CSS hides it below 1080px.
  const FILE_PATH = ED && typeof ED.filePath === 'string' ? ED.filePath : '';
  const FILE_NAME = FILE_PATH ? FILE_PATH.split(/[\\/]/).pop() : '';
  const FNAME_MAX_PX = 220;
  const FNAME_MIN_PX = 48;
  function fileNameMarkup() {
    if (!FILE_NAME) return '';
    return '<span class="ed-fname" title="' + escapeAttrText(FILE_PATH) + '">' + escapeAttrText(FILE_NAME) +
      '</span><span class="ed-fname-sep" aria-hidden="true">·</span>';
  }
  function fitFileName() {
    const statusEl = pageState.toolbarEl && pageState.toolbarEl.querySelector('.ed-toolbar-status');
    const nameEl = statusEl && statusEl.querySelector('.ed-fname');
    if (!nameEl) return;
    nameEl.style.maxWidth = '';
    statusEl.removeAttribute('data-ed-fname-fit');
    statusEl.removeAttribute('data-ed-cap-fit');
    const btns = pageState.toolbarEl.querySelectorAll('.ed-toolbar-btn, .ed-toolbar-more');
    let rowRight = 0;
    for (let i = 0; i < btns.length; i++) {
      if (getComputedStyle(btns[i]).display === 'none') continue;
      rowRight = Math.max(rowRight, btns[i].getBoundingClientRect().right + pageState.toolbarEl.scrollLeft);
    }
    const scrolls = pageState.toolbarEl.scrollWidth > pageState.toolbarEl.clientWidth + 1;
    // v3.42.0: 「N 項圖表未附說明」 stands left of the name. With its words over
    // the row's last buttons (measured at 1200px) it keeps its icon and number,
    // and the name gives way before it does.
    // (Over the Markdown pane it is hidden.)
    const capLine = statusEl.querySelector('.ed-cap-status');
    const capEl = capLine && capLine.getClientRects().length ? capLine : null;
    const capOver = () => !!capEl && capEl.getBoundingClientRect().left < rowRight + 8;
    if (capOver()) statusEl.setAttribute('data-ed-cap-fit', 'short');
    if (capOver()) statusEl.setAttribute('data-ed-fname-fit', 'none');
    if (statusEl.hasAttribute('data-ed-fname-fit') || getComputedStyle(nameEl).display === 'none') return;
    // The room the name may take: from the row's end (plus a 16px breath) to
    // where the slot would put the name's left edge at its full width.
    const nameW = nameEl.getBoundingClientRect().width;
    const free = (capEl ? capEl.getBoundingClientRect().left + nameW : nameEl.getBoundingClientRect().left + nameW) - (rowRight + 16);
    const width = Math.min(FNAME_MAX_PX, nameW, free);
    if (scrolls || free < FNAME_MIN_PX) { statusEl.setAttribute('data-ed-fname-fit', 'none'); return; }
    if (width < nameW) nameEl.style.maxWidth = Math.floor(width) + 'px';
  }

  // The toolbar's right-hand status slot says whether the file on disk matches
  // the page. Save stays manual (Ctrl/Cmd+S or the save button); this only
  // makes the state visible. role="status" (mountToolbar()) so a screen
  // reader hears it. v3.10.0: it used to name the document mode, which went
  // with source mode. The save button's aria-pressed follows 'dirty' — save
  // is not in TOOLBAR_TOGGLE_IDS, so updateToolbar() never writes it back.
  const SAVE_KEY_HINT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘S' : 'Ctrl+S';
  function paintSaveStatus(state) {
    const statusEl = document.querySelector('.ed-toolbar-status');
    if (!statusEl) return;
    // v3.26.0: an export's progress owns the slot while it runs; the save
    // state it would have shown is painted when the export ends.
    if (statusEl.getAttribute('data-state') === 'exporting') {
      holdStatusForExport(state);
      const b = pageState.toolbarBtns && pageState.toolbarBtns.save;
      if (b) b.setAttribute('aria-pressed', state === 'dirty' ? 'true' : 'false');
      return;
    }
    // setDirty() runs on every burst mutation; rewriting an unchanged role=
    // "status" region would have a screen reader re-announce it per keystroke.
    if (statusEl.getAttribute('data-state') === state) return;
    statusEl.setAttribute('data-state', state);
    // v3.27.0 (2, 9): the file name first; the state's words also go to the
    // slot's title / aria-label, which is what says them where the narrow
    // toolbar (600px and under) shows only the icon or dot.
    const text = state === 'clean' ? '已儲存'
      : state === 'dirty' ? '有未儲存的變更 · ' + SAVE_KEY_HINT + ' 儲存'
        : state === 'saving' ? '儲存中…' : '無法儲存';
    const mark = state === 'clean' ? icons.svg('check', 15)
      : state === 'dirty' ? '<i class="ed-status-dot"></i>'
        : state === 'saving' ? '' : icons.svg('circle-alert', 15);
    statusEl.innerHTML = capStatusMarkup() + fileNameMarkup() + mark + '<span class="ed-status-text">' + text + '</span>';
    statusEl.title = text;
    statusEl.setAttribute('aria-label', (FILE_NAME ? FILE_NAME + ' · ' : '') + text);
    fitFileName();
    const btn = pageState.toolbarBtns && pageState.toolbarBtns.save;
    if (btn) btn.setAttribute('aria-pressed', state === 'dirty' ? 'true' : 'false');
  }

  return {
    escapeAttrText, fitFileName, SAVE_KEY_HINT, paintSaveStatus,
  };
}

return { create, escapeAttrText };

});
