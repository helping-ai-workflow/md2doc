'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageShortcutSheet` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageShortcutSheet = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The keyboard shortcut sheet (「?」 or the toolbar's last button), and the chords that open a
// panel from anywhere on the page: Ctrl+F / Ctrl+H, Ctrl+Alt+M and 「?」.
//
// State read: nothing.
// State written: nothing.
// Gives: toggleShortcutSheet, shortcutSheetEl.
function create(page) {
  const {
    icons, switchAwayFrom, showUnexpectedFailure, captureCaretForSave, restoreCaretForSave,
    updateToolbar, exitToolbarKeynav, findMd, openFindBar, updateInfo, buildUpdateSwitch,
    cycleViewMode, closeToolbarMenu, captureModeOn, waveEditorIsModal,
  } = page;

  // ── v3.27.0 (3): the keyboard shortcut sheet ────────────────────────────
  // 「?」 (outside any text field) or the toolbar's last button. Modal: a scrim
  // over the page, focus on ✕, every key and press taken by shortcutGuard()
  // until Esc, ✕ or a press on the scrim closes it; the caret goes back where
  // it was, as after the screenshot mode.
  const SHORTCUT_GROUPS = [
    ['文字', [
      ['粗體', ['Ctrl', 'B']], ['斜體', ['Ctrl', 'I']], ['底線', ['Ctrl', 'U']], ['連結', ['Ctrl', 'K']],
      ['行內程式碼', ['Ctrl', 'E']], ['換行（同一段）', ['Shift', 'Enter']], ['貼上純文字', ['Ctrl', 'Shift', 'V']],
    ]],
    ['區塊', [
      ['插入選單', ['/']], ['縮排／取消縮排', ['Tab']], ['套用原始碼', ['Ctrl', 'Enter']], ['離開編輯', ['Esc']],
      ['上移／下移區塊', ['Ctrl', 'Shift', '↑/↓']], ['建立副本', ['Ctrl', 'D']],
      ['轉成文字／標題 1–3', ['Ctrl', 'Alt', '0–3']], ['在上方插入', ['Alt', { text: '＋點' }, '＋']],
    ]],
    ['文件', [
      ['儲存', ['Ctrl', 'S']], ['復原', ['Ctrl', 'Z']], ['重做', ['Ctrl', 'Y']], ['尋找／取代', ['Ctrl', 'F/H']],
      ['列印', ['Ctrl', 'P']], ['移到工具列', ['Alt', 'F10']], ['切換頁面／並排／原始碼', ['Ctrl', 'Alt', 'M']], ['這張表', ['?']],
    ]],
  ];

  let shortcutSheetEl = null;

  let shortcutSaved = null;
  function buildShortcutSheet() {
    const scrim = document.createElement('div');
    scrim.className = 'ed-shortcuts-scrim';
    const panel = document.createElement('div');
    panel.className = 'ed-shortcuts';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-labelledby', 'ed-shortcuts-title');
    const head = document.createElement('div');
    head.className = 'ed-shortcuts-head';
    head.innerHTML = icons.svg('keyboard', 18) + '<span id="ed-shortcuts-title">鍵盤快捷鍵</span>';
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'ed-shortcuts-close';
    close.title = '關閉';
    close.setAttribute('aria-label', '關閉');
    close.innerHTML = icons.svg('x', 16);
    close.addEventListener('click', closeShortcutSheet);
    head.appendChild(close);
    panel.appendChild(head);
    const body = document.createElement('div');
    body.className = 'ed-shortcuts-body';
    SHORTCUT_GROUPS.forEach(([group, rows]) => {
      const g = document.createElement('div');
      g.className = 'ed-shortcuts-group';
      g.textContent = group;
      body.appendChild(g);
      rows.forEach(([label, keys]) => {
        const row = document.createElement('div');
        row.className = 'ed-shortcuts-row';
        const l = document.createElement('span');
        l.className = 'ed-shortcuts-label';
        l.textContent = label;
        const k = document.createElement('span');
        k.className = 'ed-shortcuts-keys';
        keys.forEach((key) => {
          const el = document.createElement(typeof key === 'string' ? 'kbd' : 'span');
          el.textContent = typeof key === 'string' ? key : key.text;
          k.appendChild(el);
        });
        row.appendChild(l);
        row.appendChild(k);
        body.appendChild(row);
      });
    });
    panel.appendChild(body);
    const foot = document.createElement('div');
    foot.className = 'ed-shortcuts-foot';
    const mac = document.createElement('span');
    mac.textContent = 'Mac 上 Ctrl 換成 ⌘。';
    foot.appendChild(mac);
    if (updateInfo) foot.appendChild(buildUpdateSwitch());
    panel.appendChild(foot);
    scrim.addEventListener('click', closeShortcutSheet);
    return { scrim, panel };
  }
  async function openShortcutSheet() {
    if (shortcutSheetEl || captureModeOn()) return;
    exitToolbarKeynav();
    closeToolbarMenu();
    const x = window.scrollX;
    const y = window.scrollY;
    const caret = captureCaretForSave();
    if (!(await switchAwayFrom())) return;
    if (shortcutSheetEl) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount) sel.removeAllRanges();
    const { scrim, panel } = buildShortcutSheet();
    document.body.appendChild(scrim);
    document.body.appendChild(panel);
    shortcutSheetEl = panel;
    shortcutSaved = { caret, x, y, scrim };
    panel.querySelector('.ed-shortcuts-close').focus();
    window.scrollTo(x, y);
    updateToolbar();
  }
  function closeShortcutSheet() {
    if (!shortcutSheetEl) return;
    const saved = shortcutSaved;
    shortcutSaved = null;
    shortcutSheetEl.remove();
    shortcutSheetEl = null;
    if (saved && saved.scrim) saved.scrim.remove();
    const ae = document.activeElement;
    if (ae && ae !== document.body && typeof ae.blur === 'function') ae.blur();
    if (saved) {
      restoreCaretForSave(saved.caret);
      window.scrollTo(saved.x, saved.y);
    }
    updateToolbar();
  }
  function toggleShortcutSheet() {
    if (shortcutSheetEl) { closeShortcutSheet(); return undefined; }
    return openShortcutSheet();
  }
  // While the sheet is open nothing behind it takes a key or a press.
  function shortcutGuard(e) {
    if (!shortcutSheetEl) return;
    const inSheet = !!(e.target && e.target.closest && e.target.closest('.ed-shortcuts'));
    const onScrim = !!(e.target && e.target.closest && e.target.closest('.ed-shortcuts-scrim'));
    if (e.type === 'keydown') {
      e.stopImmediatePropagation();
      if (e.key === 'Escape' || (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        closeShortcutSheet();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        shortcutSheetEl.querySelector('.ed-shortcuts-close').focus();
      } else if (!(e.key === 'Enter' || e.key === ' ') || !inSheet) {
        if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) e.preventDefault();
      }
      return;
    }
    if (inSheet || onScrim) return;
    e.stopImmediatePropagation();
    if (e.cancelable) e.preventDefault();
  }
  ['keydown', 'keypress', 'beforeinput', 'paste', 'cut', 'drop', 'pointerdown', 'mousedown', 'click', 'dblclick']
    .forEach((type) => window.addEventListener(type, shortcutGuard, true));

  // The chords that open the two panels: Ctrl+F / Ctrl+H anywhere on the page
  // (the browser's own find bar cannot replace), 「?」 only where it would not
  // be typed (no text field and no editable block holds the focus).
  function typingTarget(el) {
    if (!el || el === document.body) return false;
    if (el.isContentEditable) return true;
    return /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || '');
  }
  window.addEventListener('keydown', (e) => {
    if (shortcutSheetEl || captureModeOn() || waveEditorIsModal() || e.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[fFhH]$/.test(e.key)) {
      if (!findMd) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      openFindBar(/^[hH]$/.test(e.key) ? 'replace' : 'find').catch(showUnexpectedFailure);
      return;
    }
    // v3.42.0: by the key's place: Option+M types µ on a Mac. AltGr
    // (Ctrl+Alt to Windows) types it on a German keyboard, and stays typing.
    if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.code === 'KeyM' &&
        !(e.getModifierState && e.getModifierState('AltGraph'))) {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (!e.repeat) cycleViewMode().catch(showUnexpectedFailure);
      return;
    }
    if (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey && !typingTarget(document.activeElement)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      openShortcutSheet().catch(showUnexpectedFailure);
    }
  }, true);

  return {
    toggleShortcutSheet,
    get shortcutSheetEl() { return shortcutSheetEl; },
  };
}

return { create };

});
