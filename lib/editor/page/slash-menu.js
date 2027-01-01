'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageSlashMenu` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageSlashMenu = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The list of blocks a typed "/", ＋ or 在下方插入 opens at the caret. The open menu is `slashMenu` in
// client.js, because the selection bar and every render ask for it. The list of "@"
// (ref-menu.js) is one too, with a refresh() and a keydown() of its own.
//
// State read: nothing.
// State written: slashMenu, slashComposing.
// Gives: slashSurfaceText, openSlashMenu, closeSlashMenu, refreshSlashMenu, positionSlashMenu, wireSlashMenu, slashMenuKeydown.
function create(page) {
  const {
    pageState, icons, blockCatalog, showUnexpectedFailure, activeFlightSurface, pointInSurface,
    selectionSnapshotIn, restoreSelection, SLASH_GAP_PX, SLASH_EDGE_PX, isListParaEl,
    MENU_ICON_PATHS, menuIconMarkup, isTransient, subtreeEndOf, listParaDepthFor,
    depthTransientRefused, createTransient, syncEmptyMark, depthTransientListAnchor,
    depthTransientListKinds, insertAtTransient, commitAndLiveBlock, replaceParagraphWithItem,
    snapBurstIfActive, refuseListParaInsert, toolbarTopInset, pickImageIntoParagraph,
    pickAndInsertImage, drawioStarterPicker, visioPicker, openRefMenu,
  } = page;

  // ── v3.15.0 T1: the "/" block menu (spec §3.4, D6–D9) ──────────────────
  //
  // Typing "/" in a paragraph surface (a transient included), at the surface
  // start or after whitespace, opens a fixed list of the catalogue's 27 items
  // (lib/editor/block-catalog.js) under the caret. The menu never takes
  // focus: the caret stays in the paragraph, the query is whatever the user
  // keeps typing after the "/", and the document keydown drives the cursor
  // (↑↓ move it, Enter / Tab insert it, Escape closes the menu). Every press on
  // it is a mousedown preventDefault(), so a click never blurs the burst.
  //
  // It closes when the caret leaves the query (moves before the "/", into
  // another surface, or the "/" is deleted), when the query holds whitespace
  // (a space always closes it, D7), on any render, burst end, scroll, banner
  // or Escape (resetSelToolbarState() covers render and burst end).
  const SLASH_EMPTY_TEXT = '沒有符合的區塊';
  const SLASH_FOOT_TEXT = '↑↓ 選擇　Enter 插入　Esc 關閉';

  // v3.27.0 (7): 暫存器欄位's own glyph — a register box cut into fields,
  // with the MSB / LSB ticks above it.
  const REG_ICON = '<svg class="ed-menu-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" ' +
    'focusable="false" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round">' +
    '<rect x="1.5" y="4.5" width="13" height="7" rx="1"/><path d="M5 4.5v7M8 4.5v7M11 4.5v7"/>' +
    '<path d="M1.5 2.5h3M11.5 2.5h3" stroke-linecap="round"/></svg>';
  function slashIconMarkup(name) {
    if (name === 'reg') return REG_ICON;
    if (MENU_ICON_PATHS[name]) return menuIconMarkup(name);
    return icons && icons.NAMES.indexOf(name) !== -1 ? icons.svg(name, 16) : '';
  }
  function slashSurfaceText(surface) {
    const r = document.createRange();
    r.selectNodeContents(surface);
    return r.toString();
  }
  // The query: the surface's text between the "/" and the caret, or null when
  // the menu no longer has one (focus elsewhere, a non-collapsed selection,
  // the caret before the "/", the "/" gone).
  function slashQuery() {
    const m = pageState.slashMenu;
    if (!m || !m.surface.isConnected || activeFlightSurface() !== m.surface) return null;
    const snap = selectionSnapshotIn(m.surface);
    if (!snap || snap.anchor === null || snap.anchor !== snap.focus) return null;
    const text = slashSurfaceText(m.surface);
    if (m.slashOffset >= 0 && text.charAt(m.slashOffset) !== '/') return null;
    const start = m.slashOffset + 1;
    if (snap.focus < start) return null;
    return text.slice(start, snap.focus);
  }

  function buildSlashMenuEl() {
    const el = document.createElement('div');
    el.className = 'ed-slash-menu';
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', '插入區塊');
    // Menus never steal a burst: a press keeps focus in the paragraph.
    el.addEventListener('mousedown', (e) => { e.preventDefault(); });
    el.addEventListener('click', (e) => {
      const b = e.target && e.target.closest ? e.target.closest('.ed-slash-item') : null;
      if (!b || !pageState.slashMenu || !el.contains(b)) return;
      e.preventDefault();
      const it = blockCatalog.itemById(b.getAttribute('data-ed-slash-id'));
      if (it) runSlashItem(it);
    });
    const list = document.createElement('div');
    list.className = 'ed-slash-list';
    const foot = document.createElement('div');
    foot.className = 'ed-slash-foot';
    foot.textContent = SLASH_FOOT_TEXT;
    el.appendChild(list);
    el.appendChild(foot);
    return el;
  }

  function renderSlashItems() {
    const m = pageState.slashMenu;
    const list = m.el.querySelector('.ed-slash-list');
    list.innerHTML = '';
    if (!m.items.length) {
      const empty = document.createElement('div');
      empty.className = 'ed-slash-empty';
      empty.textContent = SLASH_EMPTY_TEXT;
      list.appendChild(empty);
      return;
    }
    blockCatalog.SLASH_GROUPS.forEach((g) => {
      const members = m.items.filter((it) => it.group === g.id);
      if (!members.length) return;
      const title = document.createElement('div');
      title.className = 'ed-slash-group';
      title.textContent = g.label;
      list.appendChild(title);
      members.forEach((it) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ed-slash-item';
        b.setAttribute('role', 'option');
        b.setAttribute('tabindex', '-1');
        b.setAttribute('data-ed-slash-id', it.id);
        b.innerHTML = slashIconMarkup(it.icon);
        const label = document.createElement('span');
        label.className = 'ed-slash-label';
        label.textContent = it.label;
        b.appendChild(label);
        const hint = document.createElement('span');
        hint.className = 'ed-slash-hint';
        hint.textContent = it.hint;
        b.appendChild(hint);
        list.appendChild(b);
      });
    });
    markSlashCursor();
  }
  function markSlashCursor() {
    const m = pageState.slashMenu;
    const cur = m.items[m.cursor];
    m.el.querySelectorAll('.ed-slash-item').forEach((b) => {
      const on = !!cur && b.getAttribute('data-ed-slash-id') === cur.id;
      if (on) {
        b.setAttribute('data-ed-slash-cursor', '');
        b.setAttribute('aria-selected', 'true');
        b.scrollIntoView({ block: 'nearest' });
      } else {
        b.removeAttribute('data-ed-slash-cursor');
        b.removeAttribute('aria-selected');
      }
    });
  }
  function moveSlashCursor(step) {
    const m = pageState.slashMenu;
    if (!m || !m.items.length) return;
    m.cursor = (m.cursor + step + m.items.length) % m.items.length;
    markSlashCursor();
  }

  // 4px under the caret; above it when that would cross the viewport bottom;
  // clamped to the viewport horizontally and below the toolbar's band.
  function positionSlashMenu() {
    const m = pageState.slashMenu;
    let rect = null;
    const sel = window.getSelection();
    if (sel.rangeCount && m.surface.contains(sel.focusNode)) {
      const r = sel.getRangeAt(0).cloneRange();
      if (m.refs) { // under its @, found from behind it: in front of it may be the line above
        const [node, at] = pointInSurface(m.surface, m.slashOffset + 1);
        r.setStart(node, Math.max(0, at - 1));
        r.setEnd(node, at);
      } else r.collapse(false);
      const rs = r.getClientRects();
      if (rs.length) rect = rs[m.refs ? 0 : rs.length - 1];
    }
    if (!rect) rect = m.surface.getBoundingClientRect();
    if (m.refs) { // the line being typed stays in sight: a short list where there is little room
      m.el.style.maxHeight = '';
      const room = Math.max(window.innerHeight - rect.bottom, rect.top - toolbarTopInset()) - 2 * SLASH_GAP_PX;
      if (m.el.offsetHeight > room) m.el.style.maxHeight = Math.max(100, Math.floor(room)) + 'px';
    }
    const w = m.el.offsetWidth;
    const h = m.el.offsetHeight;
    let left = Math.min(rect.left, window.innerWidth - w - SLASH_EDGE_PX);
    left = Math.max(SLASH_EDGE_PX, left);
    let top = rect.bottom + SLASH_GAP_PX;
    if (top + h > window.innerHeight - SLASH_GAP_PX) {
      const above = rect.top - SLASH_GAP_PX - h;
      top = Math.max(toolbarTopInset() + SLASH_GAP_PX, above);
    }
    m.el.style.left = Math.round(left) + 'px';
    m.el.style.top = Math.round(top) + 'px';
  }

  function openSlashMenu(surface, slashOffset) {
    closeSlashMenu();
    if (!blockCatalog || !surface || !surface.isConnected) return;
    const el = buildSlashMenuEl();
    pageState.slashMenu = { el, surface, slashOffset, items: [], cursor: 0, query: null, lastMatchLen: 0, top: surface.getBoundingClientRect().top };
    document.body.appendChild(el);
    refreshSlashMenu();
  }
  function closeSlashMenu() {
    const m = pageState.slashMenu;
    pageState.slashMenu = null;
    if (m && m.el.parentNode) m.el.parentNode.removeChild(m.el);
  }
  // Re-reads the query after an input or a selection change: closes the menu
  // when there is none or it holds whitespace, re-filters when it changed,
  // and re-places the menu at the caret either way.
  function refreshSlashMenu() {
    const m = pageState.slashMenu;
    if (!m) return;
    if (m.refresh) { m.refresh(); return; }
    const q = slashQuery();
    if (q === null || /\s/.test(q)) { closeSlashMenu(); return; }
    if (q !== m.query) {
      m.query = q;
      const mb = m.surface.closest('.ed-block');
      m.items = blockCatalog.filterSlashItems(q, { listPara: isListParaEl(mb), listItems: depthTransientListKinds(mb) });
      m.cursor = 0;
      // v3.15.0 T2: a menu ＋ / 在下方插入 opened (no "/" typed) closes once
      // what is typed matches nothing — that is plain text being typed into
      // the new paragraph, and a standing 「沒有符合的區塊」 panel would sit over
      // the block below it and take the next click aimed there. A typed "/"
      // keeps the empty line (D7): the user asked for the menu.
      if (m.slashOffset < 0 && !m.items.length) { closeSlashMenu(); return; }
      // v3.17.0 T10 (M-a, R42): a typed "/" closes on the third character
      // past the last query that matched (q.length - lastMatchLen >= 3; the
      // empty line stays up through the first two). A path such as /usr/bin:
      // 'u' matched, 's' and 'r' did not, the second "/" is the third and
      // closes it. The text is plain paragraph text by then; nothing is removed.
      if (m.items.length) m.lastMatchLen = q.length;
      else if (q.length - m.lastMatchLen >= 3) { closeSlashMenu(); return; }
      renderSlashItems();
    }
    positionSlashMenu();
  }

  // The trigger (D6): a typed "/" (a replayed one too, R15), in a paragraph
  // surface, at the surface start or after whitespace (NBSP included — a
  // contenteditable often types a trailing space as one). Never in a heading,
  // list item, table cell or IME composition.
  function wireSlashMenu() {
    // v3.15.0 final fix wave (R96, final review I4): an IME's composition is
    // not the query yet. Re-filtering on its first keystroke (a Zhuyin `ㄅ`)
    // matched nothing, and a menu ＋ opened closes on no match, so 表 could
    // never be reached that way. The menu holds still while composing and
    // re-reads the query once the composition is committed.
    document.addEventListener('compositionstart', () => { pageState.slashComposing = true; }, true);
    // Capture phase, so nothing can stop the flag from clearing; the re-read
    // waits a task, until the committed text is in the surface.
    document.addEventListener('compositionend', () => {
      pageState.slashComposing = false;
      setTimeout(() => { if (pageState.slashMenu && !pageState.slashComposing) refreshSlashMenu(); }, 0);
    }, true);
    document.addEventListener('input', (e) => {
      if (pageState.slashMenu && !pageState.slashComposing && !e.isComposing) refreshSlashMenu();
      // v3.41.1: deleting back to a bare "/" opens the menu again too. A query
      // that matched nothing had closed it (M-a), and it stayed closed.
      const typedSlash = e.inputType === 'insertText' && e.data === '/';
      if (pageState.slashMenu || e.isComposing || !(typedSlash || /^delete\w*Backward$/.test(e.inputType))) return;
      const surface = e.target && e.target.closest
        ? e.target.closest('.ed-block[data-block-type="paragraph"] > .ed-wys-armed') : null;
      if (!surface || surface.closest('.ed-wys-cell')) return;
      const snap = selectionSnapshotIn(surface);
      if (!snap || snap.focus === null || snap.anchor !== snap.focus) return;
      const text = slashSurfaceText(surface);
      const at = snap.focus - 1;
      if (at < 0 || text.charAt(at) !== '/') return;
      if (at > 0 && !/\s/.test(text.charAt(at - 1))) return;
      openSlashMenu(surface, at);
    });
    document.addEventListener('focusout', (e) => {
      if (pageState.slashMenu && e.target === pageState.slashMenu.surface) closeSlashMenu();
    });
  }

  // The keys the open menu owns, from the document keydown (after the flight
  // hold, so a held key reaches this on its replay). Returns true when the key
  // was taken. Enter / Tab with no match close the menu and fall through.
  function slashMenuKeydown(e) {
    if (!pageState.slashMenu || e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (pageState.slashMenu.keydown) return pageState.slashMenu.keydown(e);
    const k = e.key;
    // R43 M4: Shift+Enter is a soft break: the menu closes and the key carries
    // on to insert it.
    if (e.shiftKey) { if (k === 'Enter') closeSlashMenu(); return false; }
    if (k !== 'ArrowUp' && k !== 'ArrowDown' && k !== 'Enter' && k !== 'Tab') return false;
    if (slashQuery() === null) { closeSlashMenu(); return false; }
    // R43 M3: with nothing to choose, ↑↓ move the caret (the selection change
    // then closes the menu).
    if ((k === 'ArrowUp' || k === 'ArrowDown') && !pageState.slashMenu.items.length) return false;
    if (k === 'ArrowUp' || k === 'ArrowDown') {
      e.preventDefault();
      moveSlashCursor(k === 'ArrowUp' ? -1 : 1);
      return true;
    }
    if (!pageState.slashMenu.items.length) { closeSlashMenu(); return false; }
    e.preventDefault();
    runSlashItem(pageState.slashMenu.items[pageState.slashMenu.cursor]);
    return true;
  }

  function runSlashItem(item) {
    insertSlashItem(item).catch(showUnexpectedFailure);
  }

  // Deletes [from, to) of `surface`'s text as one burst step, caret at `from`.
  function deleteSurfaceText(surface, from, to) {
    if (to <= from) return;
    const a = pointInSurface(surface, from);
    const b = pointInSurface(surface, to);
    const r = document.createRange();
    r.setStart(a[0], a[1]);
    r.setEnd(b[0], b[1]);
    snapBurstIfActive(surface, 'slash-pre');
    r.deleteContents();
    restoreSelection(surface, from, from);
    snapBurstIfActive(surface, 'slash');
    syncEmptyMark(surface);
  }

  // D8. If the paragraph holds nothing apart from "/query", it becomes the
  // item: a transient through insertAtTransient() (one op), a real paragraph
  // by one commitRangeEdit() over its range. Otherwise the "/query" (and the
  // whitespace right before it, R21) is removed, the paragraph commits as its
  // own op, and the item is inserted below it (one op). The synchronous part
  // reaches the render without an await, so keys typed meanwhile are held by
  // the flight guard and land in the inserted block.
  async function insertSlashItem(item) {
    const m = pageState.slashMenu;
    closeSlashMenu();
    if (!m || !item) return;
    // R41: in a menu ＋ / 在下方插入 opened, the typed text is the query, and
    // 文字 keeps it as the paragraph — closing the menu is all it does.
    if (item.kind === 'text' && m.slashOffset < 0) return;
    const surface = m.surface;
    const blockEl = surface.closest('.ed-block');
    if (!blockEl || !surface.isConnected) return;
    if (item.kind === 'ref') { // stays in the text
      const at = selectionSnapshotIn(surface);
      openRefMenu(surface, Math.max(0, m.slashOffset), at && at.focus !== null ? at.focus : slashSurfaceText(surface).length);
      return;
    }
    // v3.18.0 T4 (PR-8): in a continuation paragraph the menu offers 文字
    // only (filterSlashItems()'s listPara context); anything else is refused.
    // R22: a depth paragraph made from a nested item also takes the list
    // items (a sibling item at that depth, continueListAtTransient()).
    if (item.kind !== 'text' && isListParaEl(blockEl) &&
        !(item.kind === 'list' && depthTransientListAnchor(blockEl))) { refuseListParaInsert(); return; }
    const snap = selectionSnapshotIn(surface);
    const text = slashSurfaceText(surface);
    const qEnd = snap && snap.focus !== null ? snap.focus : text.length;
    let cut = Math.max(0, m.slashOffset);
    while (cut > 0 && /\s/.test(text.charAt(cut - 1))) cut--;
    const rest = text.slice(0, cut) + text.slice(qEnd);
    const emptyRest = !/\S/.test(rest) && !surface.querySelector('img');
    // v3.27.0 (7): draw.io 圖 lands like 圖片, its "picked" file the starter
    // diagram drawioStarterPicker() hands over at once.
    const imageLike = item.kind === 'image' || item.kind === 'drawio' || item.kind === 'visio';
    const picker = item.kind === 'drawio' ? drawioStarterPicker : item.kind === 'visio' ? visioPicker : undefined;
    if (emptyRest) {
      // B1 fix (I2): a real paragraph that holds only "/圖片" is replaced by
      // the picked image, and keeps its text if nothing is picked.
      if (imageLike && !isTransient(blockEl)) { pickImageIntoParagraph(blockEl, picker); return; }
      if (item.kind === 'text' || imageLike) {
        deleteSurfaceText(surface, 0, text.length);
        if (imageLike) await pickAndInsertImage(blockEl, picker);
        return;
      }
      if (isTransient(blockEl)) { await insertAtTransient(blockEl, item); return; }
      await replaceParagraphWithItem(blockEl, surface, item);
      return;
    }
    deleteSurfaceText(surface, cut, qEnd);
    const live = await commitAndLiveBlock(blockEl);
    if (!live) return;
    if (imageLike) { await pickAndInsertImage(live, picker); return; }
    const slashDepth = isListParaEl(live) ? listParaDepthFor(live) : 0;
    if (depthTransientRefused(live, slashDepth)) return;
    const t = createTransient(subtreeEndOf(live), { focus: item.kind === 'text', depth: slashDepth, keepRow: item.kind === 'text' });
    if (!t || item.kind === 'text') return;
    await insertAtTransient(t, item);
  }

  return {
    slashSurfaceText, openSlashMenu, closeSlashMenu, refreshSlashMenu, positionSlashMenu, wireSlashMenu,
    slashMenuKeydown,
  };
}

return { create };

});
