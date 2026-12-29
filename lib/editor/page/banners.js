'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageBanners` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageBanners = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The page's one banner: showError() draws a red card that stays until it is closed, showNotice()
// a small box that fades; what is on screen, and which later event may take it down.
//
// State read: nothing.
// State written: nothing.
// Gives: showBanner, bannerButton, dismissBannerEl, showError, showNotice, showWaveNotice,
//   dismissKeynavExitBanner, dismissActiveBanner, dismissRefusalBanner, dismissSwallowBanner,
//   activeBanner, activeBannerIsRefusal, activeBannerIsSwallow, activeBannerIsKeynavExit.
function create(page) {
  const {
    icons, closeSlashMenu, hideTableInsertBubbles, hideTableAddBars, hideTableEdgeMenu,
    hideTableGrips, closeLinkField, hideLinkCard, closeToolbarMenu, waveEditorIsModal,
  } = page;

  // ── banners (conflict / render-failed / save-failed) ──────────────────
  // One shared banner element. `actionLabel`+`onAction` add an extra button
  // ahead of the ✕ (e.g. the conflict card's 重新載入). Since v3.10.0 callers
  // go through showError() / showNotice() below; only an error card has a ✕.
  let activeBanner = null;
  // Review recommendation 5 (2026-08-31): whether the banner on screen is a
  // structural REFUSAL — 「無法整批操作」 and its siblings — as opposed to a
  // conflict / render-failed / save-failed notice. Only a refusal is cleared
  // by a later gesture that succeeds (see dismissRefusalBanner()); the other
  // three describe the state of the FILE or the connection and must stay until
  // the user dismisses them.
  let activeBannerIsRefusal = false;
  // F10 fix round 1 的對稱項：這條 banner 描述的是【文件現在的形狀】，跟
  // refusal 一樣需要一個「後來的事件可以把它收掉」的記號，但收掉它的條件不
  // 同（見 dismissSwallowBanner()），所以是另一個旗標而不是共用那一個。
  let activeBannerIsSwallow = false;
  // Task 9 review I3: the same shape as activeBannerIsRefusal/
  // activeBannerIsSwallow above, for the keynav-exit banner backlog #10
  // added. It needs its own dismiss condition too — see
  // dismissKeynavExitBanner()'s own comment for why Escape, specifically,
  // is the only OTHER thing allowed to clear it.
  let activeBannerIsKeynavExit = false;
  // v3.28.0: `opts` (optional) — `persist: true` keeps a notice up until it
  // is answered (no fade), `className` marks the banner.
  function showBanner(message, actionLabel, onAction, level, opts) {
    if (activeBanner) { activeBanner.remove(); activeBanner = null; }
    // Reset unconditionally: refuseStructuralListEdit() sets it back to true
    // straight after its own call, so every OTHER caller gets false without
    // having to know this flag exists.
    activeBannerIsRefusal = false;
    activeBannerIsSwallow = false;
    activeBannerIsKeynavExit = false;
    // backlog #8 fix: `.ed-conflict` now sits at `top: var(--ed-toolbar-h)`
    // (lib/md2doc.js) — the SAME floor `.ed-te-menu` (placeTeMenu(), v3.15.0
    // T7) clamps its top to (`toolbarTopInset()`, read straight from
    // --ed-toolbar-h).
    // Final-review I1 correction: an earlier draft of this comment also named
    // `.ed-toolbar-menu` here (`toggleToolbarHeadingMenu(): top = r.bottom +
    // 4`) as if that `+ 4` were the same floor. Retracted — MEASURED:
    // toggleToolbarHeadingMenu() never reads --ed-toolbar-h at all; its `r` is
    // the heading-dropdown BUTTON's own rect (a toolbar button, so already
    // near the band), not a clamp against the token. It lands near the same
    // band as a side effect of where its trigger sits, not because of a
    // shared floor. (positionSelToolbar()'s `.ed-seltb` is the same story,
    // for the same reason — see the parallel correction on the `.ed-conflict`
    // CSS comment in lib/md2doc.js.)
    // Any of the four dynamic fixed overlays below could nonetheless be
    // showing in exactly the band the banner is about to claim; without this,
    // the banner (z-index 999, above all four) would paint over whichever one
    // is open, reproducing backlog #8's own defect one layer down instead of
    // fixing it. Same four functions onAnyScroll() already calls for an
    // analogous reason (something big just happened; these four don't
    // outlive it) — reused rather than re-invented — but NOT the identical
    // call: onAnyScroll() guards its hideTableEdgeMenu() with
    // `if (!suppressEdgeMenuAutoHide)`, this call is unconditional. The one
    // window that guard exists for is runSetAlign()'s ensureTableBurstOpen()
    // span, which can itself raise a banner (a structural refusal) — but that
    // branch bails immediately and resets the flag to false before doing
    // anything the menu's reposition-in-progress state could be corrupted
    // by, so an unconditional close here has no real target to clobber.
    hideTableGrips();
    hideTableInsertBubbles();
    hideTableAddBars();
    hideTableEdgeMenu();
    closeToolbarMenu();
    // v3.15.0 T1: the "/" menu is a fifth such overlay.
    closeSlashMenu();
    // v3.15.0 T5 / T6: and so are the URL field and the link card.
    hideLinkCard();
    closeLinkField({ restore: false });
    const el = document.createElement('div');
    el.className = 'ed-conflict';
    // v3.10.0 (spec §5.2): two levels on the one .ed-conflict element (tests
    // and every dismiss path find banners by that class). 'error' is a card
    // under the toolbar that stays until closed (role alert): a problem that
    // can lose or skip an edit. 'notice' is a small box at the bottom that
    // fades after 4 seconds (role status): a refusal or an explanation.
    const lv = level === 'notice' ? 'notice' : 'error';
    el.setAttribute('data-level', lv);
    el.setAttribute('role', lv === 'error' ? 'alert' : 'status');
    const ico = document.createElement('span');
    ico.className = 'ed-msg-ico';
    ico.innerHTML = icons.svg(lv === 'error' ? 'circle-alert' : 'info', 18);
    el.appendChild(ico);
    const msg = document.createElement('span');
    msg.className = 'ed-msg-text';
    // v3.22.1 (#i6): a card that lays out its own lines passes a node.
    if (message && typeof message === 'object' && message.nodeType === 1) msg.appendChild(message);
    else msg.textContent = message;
    el.appendChild(msg);
    // v3.22.1 (#i6 / #i21 / #i22): several buttons, `[{ label, onClick, alt }]`;
    // `.alt` draws the quiet one beside the primary. The old (label, handler)
    // pair is the one-button case.
    const actions = Array.isArray(actionLabel) ? actionLabel
      : (actionLabel && onAction ? [{ label: actionLabel, onClick: onAction }] : []);
    for (const a of actions) el.appendChild(bannerButton(a));
    if (opts && opts.className) el.classList.add(opts.className);
    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'ed-msg-x';
    dismissBtn.innerHTML = icons.svg('x', 16);
    dismissBtn.setAttribute('aria-label', '關閉');
    dismissBtn.addEventListener('click', () => dismissBannerEl(el));
    // A notice has no close button: it goes away by itself.
    if (lv === 'error') el.appendChild(dismissBtn);
    document.body.appendChild(el);
    activeBanner = el;
    if (lv === 'notice' && !(opts && opts.persist)) {
      // The fade runs the SAME cleanup the ✕ does, so the flags above go back
      // to "no banner" and the next Escape is not swallowed by a stale one
      // (Review Focus 3). Hovering pauses it; leaving gives at least 0.8s back.
      let left = 4000; let t0 = Date.now(); let timer = setTimeout(() => dismissBannerEl(el), left);
      el.addEventListener('mouseenter', () => { clearTimeout(timer); left -= Date.now() - t0; });
      el.addEventListener('mouseleave', () => { t0 = Date.now(); timer = setTimeout(() => dismissBannerEl(el), Math.max(left, 800)); });
    }
    return el;
  }
  function bannerButton(a) {
    const b = document.createElement('button');
    b.type = 'button';
    if (a.alt) b.className = 'alt';
    b.textContent = a.label;
    b.addEventListener('click', a.onClick);
    return b;
  }
  // The one way a banner leaves the screen by the user's hand or by its own
  // timer: scoped to THIS element, so a newer banner that has replaced it is
  // left alone (and its flags with it).
  function dismissBannerEl(el) {
    el.remove();
    if (activeBanner === el) {
      activeBanner = null;
      activeBannerIsRefusal = false;
      activeBannerIsSwallow = false;
      activeBannerIsKeynavExit = false;
    }
  }
  function showError(message, actionLabel, onAction) { return showBanner(message, actionLabel, onAction, 'error'); }
  function showNotice(message) { return showBanner(message, null, null, 'notice'); }
  // Wave redesign Task 6b fix round 1 (spec E2): the wave editor's notices
  // must never take the place of a red card that is still up — a write-back
  // refusal, a failed save, the disk-conflict card with 重新載入. With one
  // banner on the page, showBanner() would replace it, and that card is the
  // only record of the problem. The notice is dropped instead (the editor
  // still keeps it in its own data-wave-status). Scoped to the wave editor's
  // messages rather than changed inside showNotice() for every caller: the
  // global change could only be verified by the long editor-journey suite,
  // which this phase of the redesign does not run.
  //
  // Task 11: while the editor is open the toast sits just above its hint bar
  // (spec section 4.8: 編輯器內底部置中) rather than at the viewport's
  // `bottom: 28px`. MEASURED at 1366x768 before this: the toast spanned
  // y 696-740 and the hint bar 697-729, so the toast covered the middle of
  // the bar the user reads for the next step. Measured off the bar itself, so
  // any panel size or bar height lands it right.
  function showWaveNotice(message, actionLabel, onAction) {
    if (activeBanner !== null && document.contains(activeBanner) &&
        activeBanner.getAttribute('data-level') === 'error') return null;
    const el = showBanner(message, actionLabel, onAction, 'notice');
    const hintBar = waveEditorIsModal() ? document.querySelector('.ed-wave-overlay .ed-wave-hint') : null;
    if (el !== null && hintBar !== null) {
      const top = hintBar.getBoundingClientRect().top;
      el.style.bottom = Math.max(8, Math.round(window.innerHeight - top + 8)) + 'px';
    }
    return el;
  }

  // Task 9 review I3: MEASURED AT THE TIME — `.ed-conflict` was
  // `position:fixed; top:0; z-index:999` against `.ed-toolbar`'s
  // `top:0; height:44px; z-index:101`, so the keynav-exit banner sat OVER
  // the entire bar (23/23 buttons' centre points hit-tested to the banner,
  // not their own button) the moment it appeared. Task 10 (backlog #8)
  // since moved `.ed-conflict` to `top: var(--ed-toolbar-h)` — it no longer
  // covers the bar at all, for any banner, not just this one — so that
  // geometry claim is HISTORICAL, kept here only because it is what
  // motivated wiring Escape below; do not read it as the current state of
  // `.ed-conflict`. What is still current: a keyboard user had no way to
  // take this banner down other than a mouse click on ✕ — Escape did not
  // dismiss it (showBanner() only wires a click handler onto ✕) and a
  // bare Tab is swallowed by this file's own §3.5 contract whenever nothing
  // real is focused, which is exactly the state right after this banner's
  // own cause (a stray key that just exited keynav). Escape is the one key
  // safe to wire this to: every OTHER banner this file raises (conflict /
  // save-failed / a structural refusal) describes something that must
  // survive an incidental Escape elsewhere on the page, but THIS banner's
  // entire subject is "you just left keyboard mode" — Escape asking to
  // leave a mode a second time is the same request, not a different one.
  function dismissKeynavExitBanner() {
    if (!activeBanner || !activeBannerIsKeynavExit) return false;
    activeBanner.remove();
    activeBanner = null;
    activeBannerIsKeynavExit = false;
    return true;
  }

  function dismissActiveBanner() { if (activeBanner) dismissBannerEl(activeBanner); }

  // Review recommendation 5: a refusal banner must not outlive the gesture that
  // raised it. refuseStructuralListEdit() has been dismiss-only since S1, and
  // S3 made it far more reachable (7 of the T8 sweep's 13 selection shapes
  // refuse), so 「選取範圍同時含有清單項目與其他區塊，無法整批操作」 could stand
  // over a document the user had since successfully edited — a plain lie about
  // the state of the document. Called from rerenderAll()'s success path, which
  // is the one point every structural operation reaches only by having WORKED:
  // every failure exit above it returns before this. Deliberately NOT called
  // from the Escape / clear-selection paths — dismissing a selection is not the
  // same event as a later gesture succeeding, and the refusal is still the true
  // answer to the gesture the user last attempted.
  function dismissRefusalBanner() {
    if (!activeBanner || !activeBannerIsRefusal) return;
    activeBanner.remove();
    activeBanner = null;
    activeBannerIsRefusal = false;
  }

  // F10 fix round 1 —— 吞噬的 banner 必須退場。
  //
  // 它不是 refusal，所以 dismissRefusalBanner() 不會碰它（那支只清
  // `activeBannerIsRefusal`）。退場的條件不是「後來有一次成功的編輯」而是
  // 「文件不再以沒閉合的圍欄收尾」：圍欄還開著的時候，後面的內容就還被吃著，
  // 那時候把警告收掉才是說謊。呼叫點在 applyRenderResult() 套用成功之後。
  function dismissSwallowBanner() {
    if (!activeBanner || !activeBannerIsSwallow) return;
    activeBanner.remove();
    activeBanner = null;
    activeBannerIsSwallow = false;
  }

  return {
    showBanner, bannerButton, dismissBannerEl, showError, showNotice, showWaveNotice,
    dismissKeynavExitBanner, dismissActiveBanner, dismissRefusalBanner, dismissSwallowBanner,
    get activeBanner() { return activeBanner; },
    set activeBanner(v) { activeBanner = v; },
    get activeBannerIsRefusal() { return activeBannerIsRefusal; },
    set activeBannerIsRefusal(v) { activeBannerIsRefusal = v; },
    get activeBannerIsSwallow() { return activeBannerIsSwallow; },
    set activeBannerIsSwallow(v) { activeBannerIsSwallow = v; },
    get activeBannerIsKeynavExit() { return activeBannerIsKeynavExit; },
    set activeBannerIsKeynavExit(v) { activeBannerIsKeynavExit = v; },
  };
}

return { create };

});
