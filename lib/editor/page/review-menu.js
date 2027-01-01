'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageReviewMenu` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageReviewMenu = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The toolbar's 版本與審閱 menu. A row is one line of ROWS: its icon
// (lib/editor/icons.js), its words, and the function client.js hands over for it;
// `when(tell)` calls tell(whether it can be pressed), again when that changes.
//
// State read: nothing.
// State written: toolbarMenuEl, toolbarMenuIndex.
// Gives: toggleReviewMenu.
function create(page) {
  const {
    pageState, icons, closeToolbarMenu, openCompare, exportDocument, importReview, openReview, hasComments,
  } = page;

  const ROWS = [
    { id: 'compare', icon: 'file-diff', label: '比較版本', run: openCompare },
    { id: 'export', icon: 'send', label: '匯出審閱版', run: () => exportDocument('review') },
    { id: 'import', icon: 'file-up', label: '匯入意見', run: importReview },
    { id: 'open', icon: 'message-square', label: '處理意見', run: openReview, when: hasComments },
  ];

  // The 匯出 menu's own machinery and looks (page/export-menu.js).
  function toggleReviewMenu(btnEl) {
    const wasOpen = pageState.toolbarMenuEl && pageState.toolbarMenuEl.getAttribute('data-menu') === 'review';
    closeToolbarMenu();
    if (wasOpen) return;
    pageState.toolbarMenuIndex = -1;
    const menu = document.createElement('div');
    menu.className = 'ed-toolbar-menu';
    menu.setAttribute('data-menu', 'review');
    menu.setAttribute('role', 'menu');
    ROWS.forEach((row) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ed-toolbar-menu-btn';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-review', row.id);
      item.setAttribute('tabindex', '-1');
      item.innerHTML = '<span class="ed-tb-menu-ico">' + icons.svg(row.icon, 16) + '</span><span class="ed-tb-menu-label"></span>';
      item.querySelector('.ed-tb-menu-label').textContent = row.label;
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        closeToolbarMenu();
        row.run();
      });
      if (row.when) row.when((can) => { item.disabled = !can; });
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const r = btnEl.getBoundingClientRect();
    menu.style.top = (r.bottom + 4) + 'px';
    menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - menu.getBoundingClientRect().width - 4)) + 'px';
    pageState.toolbarMenuEl = menu;
    btnEl.setAttribute('data-ed-menu-open', '');
  }

  return {
    toggleReviewMenu,
  };
}

return { create };

});
