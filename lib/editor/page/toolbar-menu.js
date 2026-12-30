'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageToolbarMenu` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageToolbarMenu = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The panels that open under a toolbar button: the heading levels, and ⋯ with the buttons that
// did not fit the row. One panel is open at a time (toolbarMenuEl, the one of export-menu.js
// too), with one keyboard cursor in it (toolbarMenuIndex).
//
// State read: toolbarEl, toolbarBtns, toolbarMoreBtn.
// State written: toolbarMenuEl, toolbarMenuIndex.
// Gives: toggleToolbarMoreMenu, moveToolbarMenuCursor, activateToolbarMenuCursor, closeToolbarMenu,
//   toggleToolbarHeadingMenu.
function create(page) {
  const {
    pageState, toolbarModel, icons, mdPaneLib, activateToolbarCursor, toolbarOverflowedIds,
    updateToolbar, viewMode, trackToolbarEdit, runToolbarAction, applyHeadingLevel,
  } = page;

  function toggleToolbarMoreMenu() {
    if (pageState.toolbarMenuEl && pageState.toolbarMenuEl.classList.contains('ed-toolbar-more-menu')) { closeToolbarMenu(); return; }
    closeToolbarMenu();
    pageState.toolbarMenuIndex = -1;
    const menu = document.createElement('div');
    menu.className = 'ed-toolbar-menu ed-toolbar-more-menu';
    menu.setAttribute('role', 'menu');
    toolbarOverflowedIds().forEach((id) => {
      const src = pageState.toolbarBtns[id];
      const def = toolbarModel.BUTTONS.find((d) => d.id === id);
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ed-toolbar-menu-btn';
      item.setAttribute('role', 'menuitem');
      item.setAttribute('data-ed-tb-more', id);
      item.setAttribute('tabindex', '-1');
      item.innerHTML = icons.svg(id === 'view-mode' ? mdPaneLib.modeButton(viewMode()).icon : def.icon, 16);
      item.appendChild(document.createTextNode(src.title));
      item.disabled = src.disabled;
      // v3.39.0: a toggle in the menu is a menuitemcheckbox whose aria-checked
      // mirrors the bar button's aria-pressed (aria-pressed is not valid on a
      // menu item), and an on item carries a check at the row's end, not only
      // the accent colour.
      if (src.hasAttribute('aria-pressed')) {
        const pressed = src.getAttribute('aria-pressed');
        item.setAttribute('role', 'menuitemcheckbox');
        item.setAttribute('aria-checked', pressed === 'true' || pressed === 'mixed' ? pressed : 'false');
        if (pressed === 'true') {
          item.insertAdjacentHTML('beforeend', icons.svg('check', 16).replace('class="ed-ico"', 'class="ed-ico ed-more-check"'));
        }
      }
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        closeToolbarMenu();
        Promise.resolve(runToolbarAction(id, pageState.toolbarMoreBtn)).catch(() => {}).then(updateToolbar);
      });
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const r = pageState.toolbarMoreBtn.getBoundingClientRect();
    menu.style.top = (r.bottom + 4) + 'px';
    const w = menu.getBoundingClientRect().width;
    menu.style.left = Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4)) + 'px';
    pageState.toolbarMenuEl = menu;
    pageState.toolbarMoreBtn.setAttribute('aria-pressed', 'true');
  }

  // ── headings ▾ ─────────────────────────────────────────────────────────
  // backlog #7 fix: the panel now carries its OWN roving cursor
  // (toolbarMenuIndex), a second index alongside the bar's toolbarRovingIndex
  // rather than a repurposing of it — the bar's cursor stays parked on
  // 'headings' the whole time the menu is open (K6's own pinned assertion:
  // Escape's first press takes the menu down and LEAVES `at: 'headings'`),
  // so the panel needed a cursor of its own rather than borrowing the bar's.
  // -1 means "nothing in the panel highlighted yet" — the state right after
  // opening, and the state K6 already pins Enter/Space's behaviour against
  // (see activateToolbarMenuCursor()'s own comment for why that case is not
  // reinterpreted as "select the first item").

  function toolbarMenuItems() {
    return pageState.toolbarMenuEl
      ? Array.prototype.slice.call(pageState.toolbarMenuEl.querySelectorAll('.ed-toolbar-menu-btn')) : [];
  }

  function paintToolbarMenuCursor() {
    toolbarMenuItems().forEach((b, i) => {
      if (i === pageState.toolbarMenuIndex) b.setAttribute('data-ed-tb-menu-cursor', '');
      else b.removeAttribute('data-ed-tb-menu-cursor');
    });
  }

  // None of the six items are ever disabled (every heading depth 1-6 is
  // always a legal target), so this is a plain wrapping step — no
  // moveToolbarCursor()-style "skip disabled" walk is needed.
  function moveToolbarMenuCursor(delta) {
    const items = toolbarMenuItems();
    if (!items.length) return;
    pageState.toolbarMenuIndex = ((pageState.toolbarMenuIndex + delta) % items.length + items.length) % items.length;
    paintToolbarMenuCursor();
    items[pageState.toolbarMenuIndex].scrollIntoView({ block: 'nearest' });
  }

  // K6 (test/editor-journey.test.js) pins Enter/Space, pressed with NOTHING
  // in the panel highlighted, as the H▾ button's own open/close toggle — the
  // same activateToolbarCursor() the bar's Enter/Space already runs for
  // every other button. Only once the user has actually moved the panel
  // cursor (toolbarMenuIndex >= 0, via ArrowUp/ArrowDown below) does
  // Enter/Space switch to activating that ITEM instead — reusing the item's
  // own click handler via .click() so keyboard and mouse activation are the
  // same code path, the same discipline activateToolbarCursor() itself
  // documents for the bar's buttons.
  function activateToolbarMenuCursor() {
    const items = toolbarMenuItems();
    const item = pageState.toolbarMenuIndex >= 0 ? items[pageState.toolbarMenuIndex] : null;
    if (!item) { activateToolbarCursor(); return; }
    item.click();
  }

  function closeToolbarMenu() {
    if (pageState.toolbarMenuEl) { pageState.toolbarMenuEl.remove(); pageState.toolbarMenuEl = null; }
    pageState.toolbarMenuIndex = -1;
    if (pageState.toolbarMoreBtn) pageState.toolbarMoreBtn.setAttribute('aria-pressed', 'false');
    // v3.26.0: the button whose menu was open stops looking pressed.
    if (pageState.toolbarEl) {
      pageState.toolbarEl.querySelectorAll('[data-ed-menu-open]').forEach((b) => b.removeAttribute('data-ed-menu-open'));
    }
  }

  function toggleToolbarHeadingMenu(btnEl) {
    if (pageState.toolbarMenuEl) { closeToolbarMenu(); return; }
    pageState.toolbarMenuIndex = -1;
    const menu = document.createElement('div');
    menu.className = 'ed-toolbar-menu';
    menu.setAttribute('data-menu', 'headings');
    [1, 2, 3, 4, 5, 6].forEach((n) => {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'ed-toolbar-menu-btn';
      item.textContent = '標題 ' + n;
      item.setAttribute('tabindex', '-1');
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        closeToolbarMenu();
        // v3.27.1: tracked and queued like the block buttons (TOOLBAR_EDIT_IDS).
        trackToolbarEdit(() => applyHeadingLevel(n)).catch(() => {}).then(updateToolbar);
      });
      menu.appendChild(item);
    });
    document.body.appendChild(menu);
    const r = btnEl.getBoundingClientRect();
    const top = r.bottom + 4;
    menu.style.top = top + 'px';
    menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - 140)) + 'px';
    // Task 9 fix round 1 (Ruling T9-5): same clamp shape as
    // openConvertSubmenu()'s .ed-handle-submenu fix above — measure the
    // panel's own rendered bottom after it is appended and positioned, and
    // shift `top` up by the bottom overflow when there is one.
    // `.ed-toolbar-menu` is `position: fixed` (lib/md2doc.js), so its own
    // getBoundingClientRect() is already in viewport coordinates and `top`
    // needs no containing-block translation the way the absolute-positioned
    // submenu did.
    const overflowBottom = menu.getBoundingClientRect().bottom - window.innerHeight;
    if (overflowBottom > 0) {
      menu.style.top = (top - overflowBottom) + 'px';
    }
    pageState.toolbarMenuEl = menu;
  }

  return {
    toggleToolbarMoreMenu, moveToolbarMenuCursor, activateToolbarMenuCursor, closeToolbarMenu,
    toggleToolbarHeadingMenu,
  };
}

return { create };

});
