'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageExportMenu` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageExportMenu = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The toolbar's 匯出 menu: PDF, HTML and 列印…, the progress in the status slot, and
// the notice or error card a run ends with.
//
// Document: lines.
// State read: structuralKeyRun, toolbarBtns.
// State written: toolbarMenuEl, toolbarMenuIndex.
// Gives: exportRun, exportHeldStatus, toggleToolbarExportMenu, exportDocument.
function create(page) {
  const {
    pageState, docState, ED, icons, EOL, switchAwayFrom, documentIsDirty, showBanner, dismissBannerEl,
    reopenBurstAtFocus, markBurstForSave, captureCaretForSave, restoreCaretForSave, updateToolbar, reviewUntold,
    closeToolbarMenu, paintSaveStatus,
  } = page;

  // ── 匯出 (v3.26.0) ─────────────────────────────────────────────────────
  // The button after 存檔 opens this menu: 匯出 PDF, 匯出 HTML（單一檔案）and
  // 列印…, then a footer saying where the files go. It is the H▾ menu's own
  // machinery (toolbarMenuEl, its roving cursor: ↑↓ Enter Esc, a press
  // elsewhere closes it), 264px wide, under the button.
  //
  // An export posts the text that is on screen, as /api/render does (an open
  // edit commits first, the way a save's does, and nothing is saved): the
  // server renders it in a child process and writes <name>.pdf / .html beside
  // the .md (POST /api/export). While it runs the button is off and spins and
  // the status slot says 正在匯出 PDF… / HTML…. The result is a notice with
  // 開啟 / 開啟資料夾 (POST /api/export-open), or one error card with the
  // way out of that error.
  const PRINT_KEY_HINT = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘P' : 'Ctrl+P';
  var exportRun = null;              // the running export's promise, or null
  var exportHeldStatus = null;       // the save status painted while one runs
  function exportFileName(format) {
    const base = String(ED.fileName || 'document.md').replace(/\.(md|markdown|mdown|mkd)$/i, '');
    return base + (format === 'pdf' ? '.pdf' : format === 'review' ? '（審閱版）.html' : '.html');
  }
  function toggleToolbarExportMenu(btnEl) {
    const wasExport = pageState.toolbarMenuEl && pageState.toolbarMenuEl.getAttribute('data-menu') === 'export';
    closeToolbarMenu();
    if (wasExport || exportRun) return;
    pageState.toolbarMenuIndex = -1;
    const menu = document.createElement('div');
    menu.className = 'ed-toolbar-menu';
    menu.setAttribute('data-menu', 'export');
    menu.setAttribute('role', 'menu');
    const rows = [
      { id: 'pdf', icon: 'file-down', label: '匯出 PDF', hint: exportFileName('pdf') },
      { id: 'html', icon: 'file-code-2', label: '匯出 HTML（單一檔案）', hint: exportFileName('html') },
      { id: 'print', icon: 'printer', label: '列印…', hint: PRINT_KEY_HINT },
    ];
    rows.forEach((row) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ed-toolbar-menu-btn';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-export', row.id);
      item.setAttribute('tabindex', '-1');
      item.innerHTML = '<span class="ed-tb-menu-ico">' + icons.svg(row.icon, 16) + '</span>' +
        '<span class="ed-tb-menu-label"></span><span class="ed-tb-menu-hint"></span>';
      item.querySelector('.ed-tb-menu-label').textContent = row.label;
      item.querySelector('.ed-tb-menu-hint').textContent = row.hint;
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        closeToolbarMenu();
        if (row.id === 'print') { window.print(); return; }
        Promise.resolve(exportDocument(row.id)).catch(() => {}).then(updateToolbar);
      });
      menu.appendChild(item);
    });
    const foot = document.createElement('div');
    foot.className = 'ed-tb-menu-foot';
    foot.textContent = '檔案存到 .md 所在的資料夾，同名檔案會被覆蓋';
    menu.appendChild(foot);
    document.body.appendChild(menu);
    const r = btnEl.getBoundingClientRect();
    const width = menu.getBoundingClientRect().width;
    menu.style.top = (r.bottom + 4) + 'px';
    menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - width - 4)) + 'px';
    pageState.toolbarMenuEl = menu;
    btnEl.setAttribute('data-ed-menu-open', '');
  }

  // Runs one export. `opts.temp` writes into the temporary folder instead
  // (the unwritable card's 改存到暫存資料夾); `opts.comparison` is a comparison's
  // page (page/compare.js), which is drawn already. Never two at once.
  function exportDocument(format, opts) {
    if (exportRun) return exportRun;
    exportRun = runExportOnce(format, opts || {}).finally(() => {
      exportRun = null;
      endExportProgress();
      updateToolbar();
    });
    updateToolbar();   // after exportRun is set: the button goes off now
    return exportRun;
  }
  async function commitWhatIsOpen() {
    while (pageState.structuralKeyRun) await pageState.structuralKeyRun;
    markBurstForSave();
    const caret = captureCaretForSave();
    const ok = await switchAwayFrom();
    restoreCaretForSave(caret);
    reopenBurstAtFocus();
    return ok;
  }
  async function runExportOnce(format, opts) {
    beginExportProgress(format);
    // What is on screen: an open edit commits (never saves), the caret stays.
    if (!opts.comparison && !(await commitWhatIsOpen())) return;
    const unsaved = documentIsDirty();
    const name = (opts.comparison ? opts.comparison.name : '') || exportFileName(format);
    let res = null;
    let body = null;
    try {
      const job = opts.comparison ? { n: opts.comparison.n } : { text: docState.lines.join(EOL) };
      if (format === 'review') Object.assign(job, { do: 'export', text: docState.lines.join('\n'), acts: reviewUntold() });
      res = await fetch(format === 'review' ? '/api/review' : opts.comparison ? '/api/compare/export' : '/api/export', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ fileId: ED.fileId, format, temp: opts.temp === true }, job)),
      });
      body = await res.json().catch(() => null);
    } catch (e) {
      res = null;
    }
    if (res && res.ok && body && body.id) {
      const shown = body.temp ? body.path : body.name;
      showExportBanner('notice', '已匯出 ' + shown + (unsaved ? '（含尚未儲存的修改）' : ''), [
        { label: '開啟', run: () => openExported(body.id, 'file') },
        { label: '開啟資料夾', alt: true, run: () => openExported(body.id, 'folder') },
      ]);
      return;
    }
    const code = body && body.error;
    if (code === 'no-browser') {
      showExportBanner('error', '找不到 Microsoft Edge 或 Chrome，無法產生 PDF。可以先匯出 HTML，再用瀏覽器列印成 PDF。',
        [{ label: '匯出 HTML', run: () => exportDocument('html', opts) }]);
    } else if (code === 'busy') {
      showExportBanner('error', name + ' 正在被其他程式開啟（例如 PDF 閱讀器），請先關閉它。',
        [{ label: '重試', run: () => exportDocument(format, opts) }]);
    } else if (code === 'damaged' || code === 'newer') {
      showExportBanner('error', code === 'damaged' ? '意見檔「' + body.name + '」的內容損壞，無法匯出審閱版。檔案保持原樣，請修復或移走後再試一次。'
        : '意見檔「' + body.name + '」是較新版本的 md2doc 存的，請先更新 md2doc。', []);
    } else if (code === 'too large' || code === 'full') {
      showExportBanner('error', '意見檔「' + body.name + '」' + (code === 'full' ? '會' : '') + '超過 64 MB，無法匯出審閱版。檔案保持原樣。', []);
    } else if (code === 'unwritable' && format === 'review') { // the comments have to stand beside the document
      showExportBanner('error', '無法寫入這個資料夾，審閱版和意見檔都要存在 .md 旁邊。', []);
    } else if (code === 'unwritable') {
      showExportBanner('error', '無法寫入這個資料夾。',
        [{ label: '改存到暫存資料夾', run: () => exportDocument(format, Object.assign({}, opts, { temp: true })) }]);
    } else {
      // Not one of the three the owner's preview drew (a render that threw,
      // the server gone): the name and the first line of what went wrong.
      const why = body && body.message ? String(body.message).split('\n')[0] : '編輯伺服器沒有回應';
      showExportBanner('error', '無法匯出 ' + name + '：' + why, []);
    }
  }
  function openExported(id, what) {
    return fetch('/api/export-open', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, what }),
    }).catch(() => {});
  }
  // A notice or an error card through showBanner()'s several-button form
  // (batch 1, `[{ label, onClick, alt }]`; one banner on screen at a time).
  // A press takes the banner down, then runs the action.
  function showExportBanner(level, message, actions) {
    let el = null;
    const list = actions.map((a) => ({ label: a.label, alt: !!a.alt, onClick: () => { if (el) dismissBannerEl(el); a.run(); } }));
    el = showBanner(message, list, null, level);
    el.setAttribute('data-export-banner', '');
    el.querySelectorAll('button').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
    return el;
  }
  function beginExportProgress(format) {
    const btn = pageState.toolbarBtns && pageState.toolbarBtns.export;
    if (btn) btn.innerHTML = icons.svg('loader-circle', 18).replace('class="ed-ico"', 'class="ed-ico ed-spin"');
    const statusEl = document.querySelector('.ed-toolbar-status');
    if (!statusEl) return;
    exportHeldStatus = statusEl.getAttribute('data-state');
    statusEl.setAttribute('data-state', 'exporting');
    statusEl.innerHTML = icons.svg('loader-circle', 16).replace('class="ed-ico"', 'class="ed-ico ed-spin"') +
      '<span>' + (format === 'pdf' ? '正在匯出 PDF…' : format === 'review' ? '正在匯出審閱版…' : '正在匯出 HTML…') + '</span>';
  }
  function endExportProgress() {
    const btn = pageState.toolbarBtns && pageState.toolbarBtns.export;
    if (btn) btn.innerHTML = icons.svg('download', 18);
    const statusEl = document.querySelector('.ed-toolbar-status');
    if (!statusEl || statusEl.getAttribute('data-state') !== 'exporting') return;
    const held = exportHeldStatus;
    exportHeldStatus = null;
    statusEl.removeAttribute('data-state');
    paintSaveStatus(held || (documentIsDirty() ? 'dirty' : 'clean'));
  }

  return {
    toggleToolbarExportMenu, exportDocument,
    get exportRun() { return exportRun; },
    get exportHeldStatus() { return exportHeldStatus; },
    set exportHeldStatus(v) { exportHeldStatus = v; },
  };
}

return { create };

});
