'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageLinkCard` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageLinkCard = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The small card under a link the caret rests in: its address, and 開啟, 編輯, 移除.
//
// State read: selToolbarEditEl.
// State written: nothing.
// Gives: hideLinkCard, watchLinkCard, linkCardState, linkCardDismissed.
function create(page) {
  const {
    pageState, showNotice, cellRangeBurst, closestMarkAncestor, linkFieldOpen, setOrRemoveLinkHref,
    openLinkFieldOnLink,
  } = page;

  // ── v3.15.0 T6: the link card ───────────────────────────────────────────
  // A collapsed caret that rests strictly inside a link for 300 ms raises a
  // small card under it: the href and the text buttons 開啟 / 編輯 / 移除.
  // Hovering never raises it (the card is about where the caret is, so a
  // pointer passing over text cannot pop it up). It is watched from
  // onSelectionChangeForToolbar() rather than a listener of its own, because a
  // test pins exactly one selectionchange listener per session. Fixed chrome
  // like the other overlays: its presses keep the focus where it is, and it
  // goes down on a scroll, Esc, a render, the burst ending, or the caret
  // leaving the link.
  const LINK_CARD_DELAY = 300;
  let linkCardState = null;      // { el, a }
  let linkCardPending = null;    // { a, timer }
  let linkCardDismissed = null;  // the link Esc was pressed in; not shown again until the caret leaves it

  function hideLinkCard() {
    if (linkCardPending) { clearTimeout(linkCardPending.timer); linkCardPending = null; }
    const c = linkCardState;
    linkCardState = null;
    if (c && c.el.parentNode) c.el.parentNode.removeChild(c.el);
  }

  // v3.15.0 final fix wave (R98, final review M-b): 開啟 opens only what a new
  // tab can show from here — http(s) and mailto. `#…` scrolls this page to
  // that id. Anything else gets a notice and never reaches window.open: a
  // relative path resolves against the editor's own URL (a second editor tab,
  // or a 404), and a javascript: href from an untrusted document would run on
  // the page that serves the write API.
  const LINK_OPEN_REFUSED_MESSAGE = '這個連結無法從編輯頁開啟（只開啟 http、https、mailto 連結）';
  const LINK_ANCHOR_MISSING_MESSAGE = '找不到這個連結指向的位置';
  function openLinkHref(href) {
    const h = String(href || '').trim();
    if (/^(https?:|mailto:)/i.test(h)) { window.open(h, '_blank', 'noopener'); return; }
    hideLinkCard();
    if (h.charAt(0) === '#') {
      let id = h.slice(1);
      try { id = decodeURIComponent(id); } catch (e) { /* keep it as typed */ }
      const target = id ? document.getElementById(id) : null;
      if (target) target.scrollIntoView({ block: 'start' });
      else showNotice(LINK_ANCHOR_MISSING_MESSAGE);
      return;
    }
    showNotice(LINK_OPEN_REFUSED_MESSAGE);
  }

  // The <a> the collapsed selection sits strictly inside (not at either edge
  // of its text), or null.
  function linkUnderCaret() {
    if (linkFieldOpen() || !pageState.selToolbarEditEl || cellRangeBurst()) return null;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!pageState.selToolbarEditEl.contains(range.startContainer)) return null;
    const a = closestMarkAncestor(range.startContainer, 'A', pageState.selToolbarEditEl);
    if (!a) return null;
    const before = document.createRange();
    before.selectNodeContents(a);
    before.setEnd(range.startContainer, range.startOffset);
    const after = document.createRange();
    after.selectNodeContents(a);
    after.setStart(range.startContainer, range.startOffset);
    return before.toString().length > 0 && after.toString().length > 0 ? a : null;
  }

  function watchLinkCard() {
    const a = linkUnderCaret();
    if (!a) { linkCardDismissed = null; hideLinkCard(); return; }
    if (linkCardDismissed === a) return;
    if ((linkCardState && linkCardState.a === a) || (linkCardPending && linkCardPending.a === a)) return;
    hideLinkCard();
    linkCardPending = { a, timer: setTimeout(() => {
      linkCardPending = null;
      if (linkUnderCaret() === a) showLinkCard(a);
    }, LINK_CARD_DELAY) };
  }

  function showLinkCard(a) {
    hideLinkCard();
    const el = document.createElement('div');
    el.className = 'ed-linkcard';
    const href = a.getAttribute('href') || '';
    const hrefEl = document.createElement('span');
    hrefEl.className = 'ed-linkcard-href';
    hrefEl.textContent = href;
    hrefEl.title = href;
    el.appendChild(hrefEl);
    function addCardBtn(label, onClick) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ed-linkcard-btn';
      b.textContent = label;
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      el.appendChild(b);
    }
    addCardBtn('開啟', () => { openLinkHref(href); });
    addCardBtn('編輯', () => {
      const root = pageState.selToolbarEditEl;
      hideLinkCard();
      if (!root || !a.isConnected) return;
      openLinkFieldOnLink(root, a);
    });
    addCardBtn('移除', () => {
      const root = pageState.selToolbarEditEl;
      hideLinkCard();
      if (!root || !a.isConnected) return;
      setOrRemoveLinkHref(root, a, '', null);
    });
    el.addEventListener('mousedown', (e) => e.preventDefault());
    document.body.appendChild(el);
    const rect = a.getBoundingClientRect();
    const cr = el.getBoundingClientRect();
    const margin = 4;
    let top = rect.bottom + 6;
    if (top + cr.height > window.innerHeight - margin) top = Math.max(margin, rect.top - cr.height - 6);
    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - cr.width - margin));
    el.style.top = top + 'px';
    el.style.left = left + 'px';
    linkCardState = { el, a };
  }

  return {
    hideLinkCard, watchLinkCard,
    get linkCardState() { return linkCardState; },
    get linkCardDismissed() { return linkCardDismissed; },
    set linkCardDismissed(v) { linkCardDismissed = v; },
  };
}

return { create };

});
