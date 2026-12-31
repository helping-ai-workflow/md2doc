'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageToolbar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageToolbar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The toolbar at the top of the page: its buttons built from the roster, their state painted,
// the block they act on, the keyboard's cursor on the row, and which buttons fit it. What a
// button does is runToolbarAction() in client.js; the panels under a button are toolbar-menu.js.
//
// State read: toolbarEl, toolbarMenuEl.
// State written: toolbarBtns, toolbarMoreBtn.
// Document: blocks.
// Gives: liveToolbarBlock, resetToolbarBlock, reaimToolbarBlockAtLine, updateToolbar, paintToolbarOverflow,
//   moveToolbarCursor, moveToolbarCursorToEdge, enterToolbarKeynav, exitToolbarKeynav,
//   toolbarKeynavBlockedByRealControl, activateToolbarCursor, buildToolbar, toolbarOverflowedIds,
//   layoutToolbar, wireToolbarTracking, toolbarBlockEl, toolbarRovingIndex.
function create(page) {
  const {
    pageState, toolbarModel, icons, docState, paintSelToolbarMarks, toolbarContext, fitFileName,
    toggleToolbarMoreMenu, runToolbarAction, closeToolbarMenu, waveEditorIsModal, commitsSettled, settleCommits, aimToolbarAtFocus,
  } = page;

  // ── v3.1.0 §4: the always-visible editing toolbar ──────────────────────
  // The version's headline feature: before this there was no toolbar at all,
  // and every editing affordance was hidden behind a hover gutter, a caret
  // position or a text selection. window.md2docToolbarModel (injected by
  // server.js, built and reviewed as lib/editor/toolbar-model.js) owns the
  // 26-button roster, the group order that decides separator placement, and
  // the whole active/disabled derivation; everything below is mounting and
  // wiring. Nothing here re-derives a button's state by hand — a second
  // opinion about when ⇥ is legal is exactly what the pure-module split
  // exists to prevent.
  //
  // EVERY existing entry point stays: the ⠿ menu, ＋ (since v3.15.0 it opens
  // the "/" block menu on a new paragraph, openInsertMenuAt()) and the
  // floating selection toolbar. This is one more road to the same
  // operations, not a replacement for any of them.
  let toolbarBlockEl = null;
  let toolbarStateSig = '';

  // Extra classes on the three inline buttons. Until v3.10.0 their text glyph
  // was the affordance (B bold, I italic, S struck) and these classes styled
  // it; the buttons draw Lucide icons now and the classes carry no CSS, but
  // they stay as stable hooks, same as .ed-seltb-b/-i/-s.
  const TOOLBAR_BTN_CLASS = {
    bold: 'ed-toolbar-b', italic: 'ed-toolbar-i', strike: 'ed-toolbar-s',
  };

  // The buttons whose model state can ever report `active: true` — i.e. the
  // real toggles, and the only ones that may carry aria-pressed. Every other
  // button is a command, not a toggle.
  // v3.2.0: derived, not mirrored. Adding a toggle to toolbar-model.js used to
  // need a matching edit here, and forgetting it made aria-pressed lie.
  //
  // v3.3.0 (F2), recorded rather than changed: `check` is outside this set on
  // purpose. It is `toggle: false` while its conversion-group siblings quote /
  // code / list / ordered-list are `toggle: true`, which is honest only for as
  // long as deriveState() never sets `check.active` — and it does not: that
  // function assigns nothing to `state.check` beyond the disabled flags every
  // button gets. What would change that is a rule lighting ☑ when the current
  // block is already a task item. The flag would have to flip in the same
  // edit, because this set is what decides whether aria-pressed is written at
  // all, and a button that can report `active` while sitting outside it says
  // nothing where it should say `true`.
  const TOOLBAR_TOGGLE_IDS = new Set(
    (toolbarModel ? toolbarModel.BUTTONS : []).filter((b) => b.toggle).map((b) => b.id));

  // The block the bar currently reports on, or null. `null` is the model's
  // documented no-block state (undo/redo/outline/preview live, everything
  // else greyed), which is exactly what rerenderAll()'s teardown wants — see
  // resetToolbarBlock() below.
  function liveToolbarBlock() {
    if (toolbarBlockEl && document.body.contains(toolbarBlockEl)) return toolbarBlockEl;
    toolbarBlockEl = null;
    return null;
  }

  // Called from rerenderAll()'s belt-and-braces teardown. A detached node's
  // getAttribute() still answers, so a tracked block that survived the
  // .content swap would keep the bar reporting a block no click can reach.
  function resetToolbarBlock() {
    toolbarBlockEl = null;
    closeToolbarMenu();
    updateToolbar();
  }

  // v3.2.1: point the bar back at the block a structural op just produced.
  //
  // rerenderAll()'s teardown calls resetToolbarBlock() (toolbarBlockEl = null,
  // bar repainted in its no-block state: 4 enabled buttons), and nothing
  // re-points it unless a focusin/click lands on a block. That is fine when
  // the op ends with focusBlockAtLine() — the surface's focus event runs
  // wireToolbarTracking()'s focusin handler, which does exactly this. It is
  // NOT fine for a target with no focusable surface (quote / code / hr), where
  // focusBlockAtLine() silently no-ops and the bar would stay collapsed on a
  // block that is right there on screen. updateToolbar() is what repaints;
  // resetToolbarBlock() is idempotent, so re-pointing after it is safe.
  // Resolves nothing and touches nothing when `line` is null or the block is
  // gone (a refusal, a rolled-back render).
  function reaimToolbarBlockAtLine(line) {
    if (line == null) return;
    const target = docState.blocks.find((b) => b.startLine === line);
    if (!target) return;
    const blockEl = document.querySelector('.ed-block[data-block-id="' + target.id + '"]');
    if (!blockEl) return;
    toolbarBlockEl = blockEl;
    updateToolbar();
  }

  let paintOwed = false;
  function updateToolbar() {
    if (!pageState.toolbarEl || !pageState.toolbarBtns || !toolbarModel) return;
    // The render has just replaced the block, and the caret is not in the new one yet: a button
    // disabled for that moment swallowed the press of a fast hand, which waits for its turn.
    if (toolbarBlockEl === null && !commitsSettled()) {
      if (!paintOwed) {
        paintOwed = true;
        // The text with the caret can be one the render kept: no focus event says so.
        settleCommits().then(() => { paintOwed = false; aimToolbarAtFocus(); updateToolbar(); });
      }
      return;
    }
    const ctx = toolbarContext();
    // Both bars, one measurement. paintSelToolbarMarks() runs BEFORE the `sig`
    // early-return below, because that signature is built from the toolbar's
    // own buttons and .ed-seltb has one — U — that none of them speaks for:
    // moving the selection between plain text and a <u> run changes nothing in
    // `state`, so the early return would fire and U would keep whatever it last
    // said. Pinned by a journey row that drives exactly that move.
    paintSelToolbarMarks(ctx.marks);
    const state = toolbarModel.deriveState(ctx);
    // selectionchange fires on every caret move, so the state is diffed
    // before any DOM is written — 23 attribute writes per keystroke is a
    // cost with no matching benefit.
    const sig = JSON.stringify(state);
    if (sig === toolbarStateSig) return;
    toolbarStateSig = sig;
    Object.keys(pageState.toolbarBtns).forEach((id) => {
      const st = state[id];
      const btn = pageState.toolbarBtns[id];
      if (!st || !btn) return;
      btn.disabled = !!st.disabled;
      // aria-pressed ONLY on the buttons that can actually be pressed-in.
      // Writing it to all 23 made a screen reader announce `undo`, `image`
      // and `table` as toggle buttons stuck in the "not pressed" state,
      // which is a lie about what they do.
      if (TOOLBAR_TOGGLE_IDS.has(id)) {
        // v3.3.0 (F2): three values, not two. `mixed` is what the five inline
        // buttons report over a selection that overlaps marks of their tag
        // without lying inside one — pressing them there removes the marks
        // rather than adding any, and 'true'/'false' can say neither.
        btn.setAttribute('aria-pressed',
          st.mixed ? 'mixed' : (st.active ? 'true' : 'false'));
      }
      // v3.10.0: every button draws the fixed Lucide icon buildToolbar() gave
      // it. A derived label (H1..H6 on `headings`) no longer reaches the
      // button's content; the title below still follows the state.
      // v3.2.1: a per-mode title CANNOT be baked in buildToolbar() — the mode
      // button's title names the NEXT state, so it has to be rewritten every
      // time the mode changes. It rides the same diffed loop as everything
      // else: `title` is part of the state object, therefore part of `sig`.
      if (typeof st.title === 'string') {
        btn.title = st.title;
        btn.setAttribute('aria-label', st.title);
      }
      if (typeof st.icon === 'string') btn.innerHTML = icons.svg(st.icon, 18);
    });
    // Label edits above change the row's width (H becomes H1, 編輯 becomes
    // 原始碼), which moves the scroll maximum, so repaint the edge hint here
    // too. Placed inside the diffed branch on purpose: an unchanged sig means
    // no attribute was written, therefore no width moved.
    paintToolbarOverflow();
    // The write above can disable the button the keyboard cursor is sitting
    // on. A real focus would have been thrown back to BODY by the browser at
    // this point, and Tab from BODY goes nowhere — driven on this build, a
    // dozen consecutive Tabs starting from BODY left activeElement on BODY
    // every time — so the keyboard would be stuck there. A virtual cursor has
    // nothing to lose: it steps to the next enabled button instead.
    const cursorBtn = toolbarRovingBtns()[toolbarRovingIndex];
    if (cursorBtn && cursorBtn.disabled) moveToolbarCursor(1);
  }

  // F12: which end of the bar still has buttons behind it. The stylesheet
  // turns each token into an edge gradient; nothing here decides how it looks.
  //
  // The one-pixel margin is a deliberate cushion and NOT a measured
  // requirement — say so rather than inventing a reason for it. Driven at 900
  // and at 420 px wide, the largest scrollLeft the bar accepts came back equal
  // to scrollWidth minus clientWidth to the pixel (42 and 522 — re-measured
  // for v3.4.0 §3, a one-off puppeteer script, not assumed: .ed-toolbar's gap
  // 6px -> 3px changed scrollWidth at EVERY width, not just the 420px one a
  // different scenario already re-pinned, so 900px needed its own fresh
  // number rather than inheriting the old 75), so a strict comparison would
  // have been correct at both. The cushion is there because scrollWidth is
  // reported as a whole number over a row whose own width is not, and what it
  // costs when the two agree is that the gradient goes out a pixel before the
  // travel ends.
  function paintToolbarOverflow() {
    if (!pageState.toolbarEl) return;
    const max = pageState.toolbarEl.scrollWidth - pageState.toolbarEl.clientWidth;
    const sl = pageState.toolbarEl.scrollLeft;
    const tokens = [];
    if (sl > 1) tokens.push('left');
    if (sl < max - 1) tokens.push('right');
    const v = tokens.join(' ');
    if (pageState.toolbarEl.getAttribute('data-ed-tb-overflow') !== v) {
      pageState.toolbarEl.setAttribute('data-ed-tb-overflow', v);
    }
  }

  // ── F12, keyboard entry to the toolbar ────────────────────────────────
  //
  // The cursor here is VIRTUAL: no toolbar button ever takes DOM focus, and
  // the caret stays exactly where the user left it. That is not a stylistic
  // choice, it is what makes the rest of this safe. buildToolbar()'s own
  // ⚠ LOAD-BEARING note records why: a toolbar <button> taking focus fires
  // the armed surface's focusout, which commits and re-renders, and the
  // selection the pressed button was about to act on is gone before its click
  // handler runs. The mousedown preventDefault() there stops that happening
  // by mouse; keeping DOM focus still means it cannot happen by keyboard
  // either, and no focusout exemption has to be invented for the way back
  // out.
  //
  // toolbarRovingIndex is an index into the bar's buttons in DOM order, or
  // -1 while the mode is off.
  let toolbarRovingIndex = -1;

  function toolbarRovingBtns() {
    // v3.27.0 (9): a button moved under ⋯ is not on the row; ⋯ is, while shown.
    return pageState.toolbarEl ? Array.prototype.slice.call(pageState.toolbarEl.querySelectorAll(
      '.ed-toolbar-btn:not([data-ed-tb-overflowed]), .ed-toolbar-more:not([hidden])')) : [];
  }

  function paintToolbarRoving() {
    const btns = toolbarRovingBtns();
    btns.forEach((b, i) => {
      if (i === toolbarRovingIndex) b.setAttribute('data-ed-tb-cursor', '');
      else b.removeAttribute('data-ed-tb-cursor');
    });
    if (!pageState.toolbarEl) return;
    if (toolbarRovingIndex < 0 || !btns[toolbarRovingIndex]) {
      pageState.toolbarEl.removeAttribute('data-ed-tb-keynav');
    } else {
      pageState.toolbarEl.setAttribute('data-ed-tb-keynav',
        btns[toolbarRovingIndex].getAttribute('data-ed-tb'));
    }
  }

  // Scroll the cursor into the strip the buttons rest in, which is narrower
  // than the bar: the mode slot occupies the right-hand end of it. The right
  // boundary is read off the slot's own rect rather than repeating the
  // padding-right the stylesheet reserves, so the two cannot drift apart.
  // The arithmetic is spelled out rather than delegated to scrollIntoView(),
  // whose contract is written against the whole chain of scrollable ancestors
  // while the only box that should move here is this one.
  function revealToolbarCursor(btn) {
    if (!pageState.toolbarEl) return;
    const bar = pageState.toolbarEl.getBoundingClientRect();
    const slotEl = pageState.toolbarEl.querySelector('.ed-toolbar-status');
    const right = slotEl
      ? Math.min(bar.right, slotEl.getBoundingClientRect().left) : bar.right;
    // Rounded AWAY from the edge being cleared, not by the nearest whole
    // number. These boxes have fractional widths while scrollLeft is stored
    // whole, so asking for a flush landing can round the button back under the
    // edge it was supposed to clear: driven with plain subtraction, walking
    // leftwards along the row at a 420px viewport parked stops at a left edge
    // of -0.39, -0.19 and -0.09, and flooring instead put every one of them
    // back inside. Rounding this way spends at most a whole pixel of extra
    // travel and cannot undershoot. What it does not buy is the last
    // fractional pixel at the very end of the travel — the row's own width
    // ends in .109 and scrollWidth is whole, so the trailing button still
    // overhangs the slot by that much with the bar scrolled as far as it
    // goes; that residue is the one the reachability row's own note describes.
    const r = btn.getBoundingClientRect();
    if (r.left < bar.left) {
      pageState.toolbarEl.scrollLeft = Math.floor(pageState.toolbarEl.scrollLeft - (bar.left - r.left));
    } else if (r.right > right) {
      pageState.toolbarEl.scrollLeft = Math.ceil(pageState.toolbarEl.scrollLeft + (r.right - right));
    }
  }

  // Steps over disabled buttons. The walk is bounded by the button count and
  // wraps, so a bar with nothing enabled would leave the index where it was
  // rather than spin — see the model's own guarantee that this cannot happen
  // (deriveState() keeps `outline` out of every disabling branch. Until
  // v3.10.0 the guarantee rested on the source-mode button `preview`; that
  // button is gone, and `outline` — enabled in all 264 ctx combinations a
  // sweep of blockType x inList x indent x dirty x hasSelection produces —
  // carries it now).
  function moveToolbarCursor(delta) {
    const btns = toolbarRovingBtns();
    if (!btns.length) return;
    let i = toolbarRovingIndex;
    for (let step = 0; step < btns.length; step++) {
      i = ((i + delta) % btns.length + btns.length) % btns.length;
      if (!btns[i].disabled) {
        toolbarRovingIndex = i;
        paintToolbarRoving();
        revealToolbarCursor(btns[i]);
        return;
      }
    }
  }

  // backlog #10: the ARIA toolbar pattern's own "jump to the edge" keys —
  // Home to the first enabled button, End to the last. `edge` is -1 for
  // Home, +1 for End. Unlike moveToolbarCursor()'s relative step, this walks
  // from the bar's own edge inward rather than from wherever the cursor
  // currently sits, so it always lands on the true first/last enabled
  // button regardless of where the cursor started.
  function moveToolbarCursorToEdge(edge) {
    const btns = toolbarRovingBtns();
    if (!btns.length) return;
    const step = edge < 0 ? 1 : -1;
    let i = edge < 0 ? 0 : btns.length - 1;
    for (let count = 0; count < btns.length; count++) {
      if (!btns[i].disabled) {
        toolbarRovingIndex = i;
        paintToolbarRoving();
        revealToolbarCursor(btns[i]);
        return;
      }
      i += step;
    }
  }

  // No "already in the mode" guard, because the key branch cannot deliver one:
  // while the mode is on, the entry chord's own key is not one of the keys the
  // mode names, so it takes the hand-back path and ends the mode instead. The
  // gesture is therefore a toggle, and that is pinned rather than inferred.
  // moveToolbarCursor() is the null guard as well — it starts by asking the
  // bar for its buttons, and answers an empty list when there is no bar.
  function enterToolbarKeynav() {
    toolbarRovingIndex = -1;
    moveToolbarCursor(1);
  }

  function exitToolbarKeynav() {
    if (toolbarRovingIndex < 0) return false;
    toolbarRovingIndex = -1;
    paintToolbarRoving();
    return true;
  }

  // Task 9 review I2: real DOM focus can land on a genuine standalone
  // control — `#doc-search-input` (backlog #9's own fix moves focus there
  // on purpose) or a `textarea.ed-raw` (backlog #6's quote/code/line fix
  // opens one) — while toolbarRovingIndex is STILL >= 0, because neither
  // fix touches it (the F12 cursor is virtual by design: "no toolbar
  // button ever takes DOM focus", see F12's own load-bearing comment
  // above). MEASURED (review): with focus in `#doc-search-input` holding
  // 'needle' at selectionStart 6, `Home`/`End`/`ArrowLeft` were ALL still
  // being read as toolbar-cursor commands (Home/End jumped the BAR to its
  // first/last button, ArrowLeft moved the bar cursor one step) instead of
  // moving the text cursor inside the input — the exact new keyboard
  // dead-end backlog #9 was supposed to fix, now reachable through #9 and
  // #10 together.
  //
  // Scoped to genuine standalone controls only — INPUT/TEXTAREA/SELECT —
  // not to `.ed-wys-armed`/`.ed-wys-cell`: wireToolbarTracking()'s own
  // focusin comment is explicit that SOME toolbar activations (list,
  // ordered-list, check, table, insert-before, insert-after)
  // deliberately land a focusin on an editable block WITHOUT ending keynav,
  // so a real block surface must not trip this bail.
  //
  function toolbarKeynavBlockedByRealControl() {
    const ae = document.activeElement;
    // v3.42.0: the Markdown pane is the document, as a block's surface is (a
    // press in it ends the mode, see mdPane's leaveToolbar).
    if (!ae || ae.classList.contains('ed-md-ta')) return false;
    return !!(ae.tagName && (ae.tagName === 'INPUT' ||
      ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT'));
  }

  // Activation goes through the same call the click handler makes, so a
  // keyboard press and a mouse press cannot drift apart.
  //
  // WHERE THE CARET ENDS UP AFTERWARDS, driven button by button over the
  // enabled row in a plain paragraph, pressing Enter on the cursor and then
  // typing to see whether the characters land anywhere — UPDATED for Task 9
  // (backlog #6), which fixed both bullets below. (A third, the source-mode
  // button's return trip leaving the caret on BODY, was still open when
  // v3.10.0 removed source mode altogether.)
  //
  //   * FIXED: quote, code and line used to end on BODY with typing going
  //     nowhere, clean burst and dirty one alike. restoreAfterStructuralOp()'s
  //     `allowRawEditRescue` (convertBlockViaMenu() only — see its own
  //     comment) now opens that block's raw editor instead, so typing lands
  //     there, and insertBlockBelow()'s `kind === 'line'` branch selects the rule.
  //   * FIXED: undo, redo and image used to join them ONLY when the surface
  //     had an uncommitted edit (switchAwayFrom()'s own commit-and-render is
  //     what dropped the caret). undoViaToolbar()/redoViaToolbar()/
  //     imageViaToolbar() now wrap the same captureCaretForSave()/
  //     restoreCaretForSave() pair saveViaToolbar() uses.
  //
  // A mouse click on those same buttons does exactly the same thing, so none
  // of this is something the keyboard route introduced.
  function activateToolbarCursor() {
    const btn = toolbarRovingBtns()[toolbarRovingIndex];
    if (!btn || btn.disabled) return;
    // Task 9 review M3: `true` — this IS the keyboard activation path (the
    // only caller of runToolbarAction() that is), threaded through so
    // toggleOutlineSidebar() can tell a keyboard Enter/Space apart from a
    // mouse click on the identical button. See its own comment for why
    // `toolbarRovingIndex >= 0` alone was the wrong test.
    Promise.resolve(runToolbarAction(btn.getAttribute('data-ed-tb'), btn, true))
      .catch(() => {}).then(updateToolbar);
  }

  function buildToolbar() {
    const bar = document.createElement('div');
    bar.className = 'ed-toolbar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', '編輯工具列');
    const btns = {};
    let prevGroup = null;
    toolbarModel.BUTTONS.forEach((def) => {
      // GROUPS order doubles as separator placement: one divider wherever
      // consecutive buttons change group.
      if (prevGroup !== null && def.group !== prevGroup) {
        const sep = document.createElement('span');
        sep.className = 'ed-toolbar-sep';
        bar.appendChild(sep);
      }
      prevGroup = def.group;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ed-toolbar-btn' +
        (TOOLBAR_BTN_CLASS[def.id] ? ' ' + TOOLBAR_BTN_CLASS[def.id] : '');
      btn.innerHTML = icons.svg(def.icon, 18);
      btn.title = def.title;
      btn.setAttribute('aria-label', def.title);
      btn.setAttribute('data-ed-tb', def.id);
      // Not a tab stop, same as the ⠿ / ＋ gutter buttons: this is chrome,
      // and the Tab key belongs to the document's own structure.
      btn.setAttribute('tabindex', '-1');
      // ⚠ LOAD-BEARING, not a nicety. Without it the five inline-format
      // buttons are dead on arrival: a <button> taking focus on mousedown
      // fires the armed surface's focusout, which commits and re-renders,
      // so applyMarkToggle()'s `selToolbarEditEl` is null and the selection
      // is gone before the click handler ever runs. buildSelToolbar() and
      // both table grip builders defend themselves the identical way.
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        Promise.resolve(runToolbarAction(def.id, btn)).catch(() => {}).then(updateToolbar);
      });
      bar.appendChild(btn);
      btns[def.id] = btn;
    });
    // Fix round 1, item 3: a click on a DISABLED toolbar button used to take
    // the caret with it — the same gesture and the same symptom this release
    // exists for. MEASURED, and the two halves matter separately:
    //
    //  * `mousedown` and `click` are NOT dispatched at all for a disabled
    //    <button> — 0 of each at a capture-phase listener on `document`, for
    //    the whole propagation path, so the per-button mousedown
    //    preventDefault() a few lines above cannot run and neither could one
    //    on this container.
    //  * `pointerdown` IS dispatched (1 at that same document listener) and is
    //    cancellable, and cancelling it suppresses the compatibility mousedown
    //    together with its default action — which is the focus move.
    //
    // Driven, caret in a paragraph, clicking the disabled 🅑: without this
    // handler activeElement was BODY in both the untouched-burst state (bar
    // still 15) and the typed-in state (bar down to 4, because that focusout
    // ran a full commit + render); with it, P.ed-wys-armed / 15 in both.
    //
    // Scope: capture phase on the bar, and preventDefault() ONLY when the
    // press resolves to a disabled button. Never stopPropagation() — the
    // document-level pointerdown delegator (table grips, ⠿ block drag, block
    // selection) still sees the event, and finds nothing to arm, exactly as
    // before. An ENABLED button, a separator, the status slot and the bar's
    // own background are all untouched. The H▾ dropdown is NOT inside this
    // subtree (toggleToolbarHeadingMenu() appends it to document.body), so it
    // is out of reach here and keeps its own per-item mousedown handler.
    bar.addEventListener('pointerdown', (e) => {
      const pressed = e.target && e.target.closest ? e.target.closest('button') : null;
      if (pressed && pressed.disabled) e.preventDefault();
    }, true);
    pageState.toolbarBtns = btns;
    // v3.1.0 的 spec 承諾「元素存在但無內容，§3 上線時填入、不需要重排版面」，
    // 但元素從未被建立。這裡把承諾兌現：佔好寬度。v3.10.0 起它顯示存檔狀態
    // （paintSaveStatus()）；原本寫的模式名稱隨原始碼模式一起移除。
    const statusEl = document.createElement('span');
    statusEl.className = 'ed-toolbar-status';
    // Final wave, M7: the only announcement a mode switch ever gets. Every
    // toolbar button is `tabindex="-1"` (see buildToolbar()'s own note), so a
    // screen reader is never focused on the mode button when it is pressed and
    // hears nothing about the state that just changed; the slot's text is the
    // only thing that says so. `role="status"` carries an implicit
    // aria-live="polite", and the explicit attribute is written alongside it
    // because that implication is the part assistive tech has historically
    // been inconsistent about — belt and braces, one line, no layout cost.
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    // v3.27.0 (9): ⋯ sits after the last button, hidden until the row is cut.
    pageState.toolbarMoreBtn = buildToolbarMoreButton();
    bar.appendChild(pageState.toolbarMoreBtn);
    bar.appendChild(statusEl);
    return bar;
  }

  // ── v3.27.0 (9): the toolbar's ⋯ 更多 ─────────────────────────────────
  // At any width, the buttons that do not fit the row leave it, from the
  // first one that would cross, and ⋯ at the row's end lists them (icon +
  // title), so no toolbar action ever needs a sideways scroll. The row's end
  // is its content edge (the bar's padding-right is the status slot's
  // reserve, so the cut does not move with the save state's words); at
  // NARROW_TOOLBAR_PX and under, where the slot shows only its icon or dot,
  // it is the slot's left edge. 大綱 (TOOLBAR_PINNED) never leaves the row:
  // below 1080px it is the edit page's only way into the outline drawer
  // (T11-2). Measured from the row as laid out, not a fixed list, so a
  // roster change or a wider font moves the cut by itself.
  const NARROW_TOOLBAR_PX = 600;
  const TOOLBAR_PINNED = ['outline'];
  function buildToolbarMoreButton() {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-toolbar-more';
    b.innerHTML = icons.svg('ellipsis', 18);
    b.title = '更多';
    b.setAttribute('aria-label', '更多');
    b.setAttribute('aria-haspopup', 'menu');
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('data-ed-tb', 'more');
    b.setAttribute('tabindex', '-1');
    b.hidden = true;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleToolbarMoreMenu();
    });
    return b;
  }
  function toolbarOverflowedIds() {
    if (!pageState.toolbarBtns) return [];
    return toolbarModel.BUTTONS.map((d) => d.id)
      .filter((id) => pageState.toolbarBtns[id] && pageState.toolbarBtns[id].hasAttribute('data-ed-tb-overflowed'));
  }
  function layoutToolbar() {
    if (!pageState.toolbarEl || !pageState.toolbarBtns || !pageState.toolbarMoreBtn) return;
    const kids = Array.prototype.slice.call(pageState.toolbarEl.querySelectorAll('.ed-toolbar-btn, .ed-toolbar-sep'));
    const before = toolbarOverflowedIds().join(',');
    kids.forEach((k) => k.removeAttribute('data-ed-tb-overflowed'));
    pageState.toolbarMoreBtn.hidden = true;
    pageState.toolbarEl.scrollLeft = 0;
    const barR = pageState.toolbarEl.getBoundingClientRect();
    let limit = barR.left + pageState.toolbarEl.clientWidth - (parseFloat(getComputedStyle(pageState.toolbarEl).paddingRight) || 0);
    if (window.innerWidth <= NARROW_TOOLBAR_PX) {
      const statusEl = pageState.toolbarEl.querySelector('.ed-toolbar-status');
      const sr = statusEl ? statusEl.getBoundingClientRect() : null;
      if (sr && sr.width > 0) limit = Math.min(limit, sr.left - 6);
    }
    const btnEls = kids.filter((k) => k.classList.contains('ed-toolbar-btn'));
    const last = btnEls[btnEls.length - 1];
    if (last && last.getBoundingClientRect().right > limit) {
      pageState.toolbarMoreBtn.hidden = false;
      const pinned = (k) => TOOLBAR_PINNED.indexOf(k.getAttribute('data-ed-tb')) !== -1;
      const gap = parseFloat(getComputedStyle(pageState.toolbarEl).columnGap) || 0;
      // The first button whose right edge crosses room.
      const cutAt = (room) => {
        for (let i = 0; i < kids.length; i++) {
          if (kids[i].classList.contains('ed-toolbar-btn') && kids[i].getBoundingClientRect().right > room) return i;
        }
        return kids.length;
      };
      const room = limit - pageState.toolbarMoreBtn.getBoundingClientRect().width - gap;
      let cut = cutAt(room);
      // A pinned button at or past the cut stays on the row, after the last
      // kept one: the cut makes room for it too (every pinned button is then
      // past the new cut, which only moves left).
      const keptPinned = kids.slice(cut).filter((k) => k.classList.contains('ed-toolbar-btn') && pinned(k));
      if (keptPinned.length) {
        cut = cutAt(room - keptPinned.reduce((w, k) => w + k.getBoundingClientRect().width + gap, 0));
      }
      // A separator left at the row's end has nothing after it to separate.
      while (cut > 0 && kids[cut - 1].classList.contains('ed-toolbar-sep')) cut--;
      for (let i = cut; i < kids.length; i++) {
        if (!(kids[i].classList.contains('ed-toolbar-btn') && pinned(kids[i]))) kids[i].setAttribute('data-ed-tb-overflowed', '');
      }
    }
    if (toolbarOverflowedIds().join(',') !== before && pageState.toolbarMenuEl && pageState.toolbarMenuEl.classList.contains('ed-toolbar-more-menu')) {
      closeToolbarMenu();
    }
    // A cursor on a button that just left the row steps to one still on it.
    if (toolbarRovingIndex >= 0) {
      const btns = toolbarRovingBtns();
      if (toolbarRovingIndex >= btns.length) toolbarRovingIndex = btns.length - 1;
      paintToolbarRoving();
    }
    fitFileName();
    paintToolbarOverflow();
  }

  function wireToolbarTracking() {
    // Which block the bar reports on. Delegated at document level (never a
    // per-block listener) for the same reason every other affordance in this
    // file is: blocks are rebuilt wholesale on every render.
    document.addEventListener('focusin', (e) => {
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('.ed-toolbar') || e.target.closest('.ed-toolbar-menu')) return;
      const blockEl = e.target.closest('.ed-block');
      if (!blockEl) return;
      toolbarBlockEl = blockEl;
      updateToolbar();
    });
    document.addEventListener('click', (e) => {
      // v3.4.0 batch3 Task 6: the page has TWO document-level `click`
      // delegates, and for one round only the other one asked. Nothing behind
      // the modal takes clicks — measured benign here today (the toolbar menu
      // cannot be open behind a modal, keynav cannot be entered while the main
      // keydown returns first, and `closest('.ed-block')` is null for anything
      // in the overlay), but "benign today" is a property of the three branches
      // below rather than of the boundary, and the next branch added here would
      // inherit an unguarded seat behind a modal.
      if (waveEditorIsModal()) return;
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('.ed-toolbar') || e.target.closest('.ed-toolbar-menu')) return;
      closeToolbarMenu();
      // F12: a press somewhere else is a hand-back, so the bar's keyboard
      // cursor goes with it. Deliberately hung on click and not on focusin:
      // SOME activations do land a focusin on an editable surface, and hanging
      // the hand-back there would end the mode after a single press for those.
      // Driven with an uncommitted edit pending, the ones that fire a focusin
      // are list, ordered-list, check, table, insert-before, insert-after and
      // preview; headings, outline, and everything in the landing note on
      // activateToolbarCursor() fire none. So this cannot be a blanket claim
      // about activation, and the earlier version of this comment made it one.
      exitToolbarKeynav();
      const blockEl = e.target.closest('.ed-block');
      if (blockEl) toolbarBlockEl = blockEl;
      updateToolbar();
    });
    // NOTE: there is deliberately NO selectionchange listener here — the
    // burst's own onSelectionChangeForToolbar() calls updateToolbar() for us.
    // See that function for why a second one must not be attached.
  }

  return {
    liveToolbarBlock, resetToolbarBlock, reaimToolbarBlockAtLine, updateToolbar,
    paintToolbarOverflow, moveToolbarCursor, moveToolbarCursorToEdge, enterToolbarKeynav,
    exitToolbarKeynav, toolbarKeynavBlockedByRealControl, activateToolbarCursor, buildToolbar,
    toolbarOverflowedIds, layoutToolbar, wireToolbarTracking,
    get toolbarBlockEl() { return toolbarBlockEl; },
    set toolbarBlockEl(v) { toolbarBlockEl = v; },
    get toolbarRovingIndex() { return toolbarRovingIndex; },
  };
}

return { create };

});
