'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageRenderApply` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageRenderApply = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A render put on the page: only the blocks that changed when what is on the page is still what was drawn last, all of it
// otherwise. Everything that pointed into the blocks it replaces is let go, re-armed or pointed at the new ones here.
//
// Document: blocks, drawBlocks, lines, stack, undrawBlocks.
// Render state: captureAtDraw, drawParts, drawnLines, drawnParts, drawnUnclosed, landed, partsAreSeeded, undrawParts.
// State read: historyRendersInFlight.
// State written: activeEditor, currentBurst, patchLandedSurface, pristineInsert, transient.
// Gives: domMatchesLastRender, applyRenderResult.
function create(page) {
  const {
    pageState, renderState, docState, contentEl, reapDiagramPanel, setDirty, banners, showError, dismissSwallowBanner,
    SWALLOW_MESSAGE, endsWithUnclosedFence, absorbedOutsideContent, dismissRenderFailureCard, ensureDiagramEngines,
    captureForReconcile, reconcileCodeChips, blockContentEl, armEditables, closeGutterMenu, transientSurfaceEmpty,
    transientIsOnlyBlock, focusTransientStart, scheduleOutlineRefresh, ensureEmptyDocTransient, startBurst,
    blockElAtLine, applySelectionClasses, rebuildBlockSelection, blockRecOf, startTableBurst, hideTableInsertBubbles,
    hideTableAddBars, hideTableEdgeMenu, hideTableGrips, cancelTeDrag, cancelBlockDrag, resetSelToolbarState,
    resetToolbarBlock, scrollPageTo, drawCaptionSlots, reconcileDiagramEditBtn, reconcileImageToolbar,
    reconcileSheetToolbar, numberPatch, numbersDrawn,
  } = page;

  // v3.2.0 Task F: patch-vs-fallback dispatch.
  //
  // `scrollY`/`declaredRange` are rerenderAll()'s own pre-fetch captures
  // (see its comments) — applyFullRender() needs them for the same
  // window.scrollTo()/rebuildBlockSelection() calls the tail always made,
  // but as a sibling function it cannot reach rerenderAll()'s locals by
  // closure, so they ride along here instead.
  //
  // `scrollY` is forwarded to applyFullRender() ONLY (controller ruling F3):
  // the fallback needs it because `contentEl.innerHTML = ...` destroys and
  // rebuilds every node, collapsing the scroll extent to zero for an instant;
  // the patch path leaves the prefix and suffix nodes attached, so the scroll
  // position never moves and re-applying a pre-fetch scrollY would fight the
  // browser (the reader may legitimately be somewhere else by the time the
  // response lands).
  //
  // `editRange` gates the patch attempt AS A BOOLEAN and in no other way: the
  // 3 call sites with no committed op pass nothing and fall back by contract.
  // Its VALUE is forwarded to patchmap(), which never reads it (決議 4(b) — it
  // is advisory, and seeding the span from an op's line range measurably
  // widens the answer), so neither the direction nor the width of the range
  // affects the plan. The first commit after a page load is ALWAYS a full
  // render. That is specified behaviour, not a bug: the parts it would be
  // compared against were read back off the page (`partsAreSeeded`,
  // render-state.js), and patchmap() diffs the strings.
  // Fix round 2: applyPatch()'s index arithmetic addresses `contentEl`'s
  // element children POSITIONALLY against `renderState.drawnParts`. That
  // correspondence is not free — several gestures mutate .content's child list DIRECTLY, in the
  // window between two renders, and every one of them breaks it:
  //
  //   :insertListItemAfter()   inserts a PROVISIONAL li (no data-block-id at
  //                            all) as a sibling before its own commit renders
  //   :splitListItemAtCaret()  same shape, on Enter inside a li
  //   :duplicateListItem()     inserts cloneNode()d copies, which carry the
  //                            ORIGINAL's data-block-id — duplicated ids
  //   :moveListItem()          re-inserts existing li elements at a new
  //                            position: the COUNT is unchanged and every id
  //                            is still present, only the ORDER moved
  //   :removeListItem()        REMOVES li elements outright (the Backspace-
  //                            join and multi-item-delete paths), so the
  //                            child count drops below the parts'
  //                            before the render that would explain it
  //
  // MEASURED on the ＋→清單 gesture with a dirty burst open on the anchor
  // (test/editor-client-runtime.test.js:3918): two commits land back to back,
  // and at the second one there are 3 parts while contentEl has 4
  // children. patchmap computes a zero-width insertion at index 2, the removal
  // loop removes nothing, and the fragment is inserted BEFORE the provisional
  // node — which nobody then removes. Four li blocks where three belong. The
  // fallback never had the problem: `innerHTML =` wipes whatever the gesture
  // left behind.
  //
  // So the patch path checks, cheaply and positionally, that the DOM still
  // reads exactly as the last render left it: same number of children, and
  // child i still carrying block i's id. Any of the four mutations above fails
  // one of those, and that render falls back — i.e. exactly the pre-v3.2.0
  // behaviour for those gestures, which is why this cannot regress them.
  //
  // ⚠ What it does NOT check is whether a kept node's MARKUP still equals the
  // part that produced it — a gesture that rewrites an attribute in place
  // (data-indent, data-list-start) without changing the child list passes this
  // guard. That is a different family (kept nodes carrying stale local state)
  // and is tracked separately; do not grow this predicate into it without
  // measuring the cost, because unlike this walk that one is not O(1) per node.
  function domMatchesLastRender() {
    if (!Array.isArray(renderState.drawnParts) || !Array.isArray(docState.blocks)) return false;
    if (docState.blocks.length !== renderState.drawnParts.length) return false;
    const kids = contentEl.children;
    if (kids.length !== renderState.drawnParts.length) return false;
    for (let i = 0; i < kids.length; i++) {
      // Compared against blocks[i].id rather than against `i`: the two are the
      // same today (blockmap.js hands out a positional ordinal, which is what
      // makes patchmap's idDelta rewrite work at all) but the JOIN KEY is the
      // id, and stating it that way is what keeps this honest if that identity
      // is ever relaxed.
      if (kids[i].getAttribute('data-block-id') !== String(docState.blocks[i].id)) return false;
    }
    return true;
  }

  // v3.30.0 (perf): the DOM a patch may still be applied to when it does not
  // read exactly as the last render left it. Two gestures put a child with no
  // data-block-id into `.content` ahead of their own commit: the transient
  // being committed (resolveTransientBurst()) and the right half a paragraph or
  // a list item split draws (splitSurfaceAtCaret(), insertListItemAfter()).
  // Each forced the full redraw, about half a second on a spec-sized document,
  // where the full redraw's only effect on that child is to take it away. A
  // patch takes it away too, when every such child sits inside the span the
  // patch replaces (patchmap.js cover()): the result is the same child list.
  // Anything else (a clone, a moved or a missing block) still falls back, as domMatchesLastRender()
  // describes. → { extras } (empty when the DOM reads exactly), or null.
  function patchableDom() {
    if (domMatchesLastRender()) return { extras: [] };
    if (!Array.isArray(renderState.drawnParts) || !Array.isArray(docState.blocks) || docState.blocks.length !== renderState.drawnParts.length) return null;
    const extras = [];
    let real = 0;
    for (const el of Array.prototype.slice.call(contentEl.children)) {
      if (el.hasAttribute('data-block-id')) {
        if (real >= docState.blocks.length || el.getAttribute('data-block-id') !== String(docState.blocks[real].id)) return null;
        real++;
      } else if ((pageState.transient && el === pageState.transient.el) ||
                 (el.classList.contains('ed-block') && /^(paragraph|li)$/.test(el.getAttribute('data-block-type')) &&
                  !el.hasAttribute('data-ed-transient') && !el.hasAttribute('data-list-para'))) {
        extras.push({ el: el, after: real - 1 });   // `after`: the real child before it
      } else {
        return null;
      }
    }
    if (real !== renderState.drawnParts.length) return null;
    return { extras: extras };
  }

  async function applyRenderResult(j, editRange, scrollY, declaredRange, isReconcile) {
    // R83: the reconciliation redraw takes the open raw box (touched or not)
    // and the focused surface NOW, synchronously before the DOM is replaced
    // (no await lies between here and applyFullRender()'s innerHTML), so
    // whatever was typed into the box while the redraw was out is kept.
    if (isReconcile) renderState.captureAtDraw(captureForReconcile());
    // F10 —— 判別式：【形狀 ∧ 歸屬】。
    //
    // 第一版是純計數（Δblocks < 0 且 Δlines >= 0）。實測它在再普通不過的編輯
    // 上就會叫，磁碟位元組卻完全正確 —— 全文原始碼裡把一行的字清掉但行留著
    // （blocks 4->3、lines 8->8）、⠿「MD 原始碼」裡把一段清成空字串或一個空白
    // （同樣 4->3、8->8）、把每一段的字都清掉（4->1、8->8）。計數分不開「一個
    // 區塊因為自己的內容被清空而消失」與「一個區塊因為被別人吸收而消失」。
    //
    // 第二版是「形狀 ∧ 區塊少了」。形狀那一半擋掉了上面那族，但效果那一半只
    // 是計數換個位置，於是放進來一族新的：使用者把收尾圍欄連同它後面的東西一
    // 起【刪掉】（往檔尾 trim），區塊照樣 4~5 掉到 3、文件照樣以沒閉合的圍欄
    // 收尾，可是圍欄後面本來就沒東西了 —— 是使用者自己刪的。那時候那句話的
    // 每一個子句都是假的。
    //
    // 這一版把效果那一半換成【歸屬】（見 absorbedOutsideContent()）：新的尾端
    // 圍欄的本文裡，有沒有哪一行在上一份 render 裡活在 code block 外面、而在
    // 這一份已經不在外面了。吞噬時有（那些行被吃進去了），修剪時沒有（那些行
    // 不見了，不是搬進去）。
    //
    // 每一項各擋掉一族，而且各有一列 journey 案例釘住它 —— 把那一項【單獨】拿
    // 掉，那一列就紅。這是機械掃出來的，不是看出來的：判別式、歸屬測試自己的組
    // 成、圍欄配對器的每一條規則，各自單獨 ablate 一次，每次都把 F9／F10 那一段
    // 的案例逐列跑過，記錄哪一列紅。
    //   nowUnclosed              —— 使用者自己按「轉換成 › 程式碼」把重複的一段
    //                               包進圍欄裡，外面的份數當然少一份，但文件並沒
    //                               有以沒閉合的圍欄收尾（PIN-shape）
    //   !renderState.drawnUnclosed —— 一開檔就沒閉合的文件靠它不被誣賴（PIN-prev、
    //                               G7）
    //   absorbedOutsideContent   —— 往檔尾 trim 與「圍欄後面沒東西」靠它擋
    //                               （K2 的 X4／P1／P2／P7、控制列 C3）
    //
    // 量到的漏網（false negative；同一次掃描量到的誤報是零）。把一道 '```' 用
    // 全文原始碼插進 baseline（'# Doc' / 'Alpha.' / 一段 ```js 圍欄 / '## Next' /
    // 'Bravo.' / 'Charlie.' / '- x' / '- y'）的每一個行位置，逐一【驅動】過，
    // 再拿 buildBlockMap 算出的真值（有沒有本來在 code block 外面的非空行跑進
    // 去了）對答案：
    //   插在第 6..16 行之前   真的吃到東西 → 有叫
    //   插在第 4、5、17、18 行之前   什麼都沒吃到 → 沒叫（正確）
    //   插在第 1、2、3 行之前   真的吃到東西 → 【沒叫】
    // 第 1/2/3 行那些格的機制跟計數無關：新的開頭圍欄跟文件裡【原本就有的】
    // 那道收尾圍欄配成一對，所以吃掉東西的那個 code block 是【閉合】的，文件
    // 也不是以沒閉合的圍欄收尾 —— 形狀那一半看不到它。而且那個結果跟使用者
    // 自己按 ⠿「轉換成 › 程式碼」得到的形狀一模一樣（同一份語料裡那一列必須
    // 靜默），兩者只差在意圖，文件本身分不出來。
    //
    // 另一族漏網（同樣是量到的，同樣不打算靠再改一版判別式去關）：**同一次編輯
    // 刪掉收尾圍欄，而且也刪掉了被吃那一行內容的另一份**。被吃的那一行前半成
    // 立（圍欄外面的份數變少），但後半的整份文件份數也跟著少了，所以那一行自己
    // 不成立，於是靜默。瀏覽器裡驅動確認過：'Bravo.' 在圍欄裡與圍欄外各一份，
    // 刪掉圍欄裡那一份與收尾圍欄之後，外面那個 'Bravo.' 真的被吃進去（區塊由
    // 區塊數真的變少、磁碟是 '# Doc\n\n```js\n\nBravo.\n'），banner 不出現。
    //
    // 為什麼不關：拿「這一行在圍欄裡的份數變多了」（nowIn > wasIn）去換掉後半，
    // 在同一份位置真值的掃描上只關掉一部分漏網，卻把誤報從零帶到有 —— 對一個
    // 警告來說，誤報那個方向才是致命的（叫錯一次，使用者就再也不信它），而漏掉
    // 一次警告只是把使用者留在 v3.3.0 之前的狀態：本來就沒有信號。所以這些
    // 漏網是**寫下來的已知缺口**，不是待修的 bug，也刻意不寫成測試案例 —— 把缺
    // 口釘成「預期行為」會讓將來真的補起來時看起來像退步。
    //
    // 反方向已知的例外，而且它是**設計的極限、不是沒修**：使用者往檔尾 trim，
    // 同一次編輯又把被 trim 掉那一行的內容複製進圍欄本文。實測那些手勢產生的
    // 文件**逐位元組相同**（'# Doc\n\n```sh\nsetup\nsetup\n' —— 一邊是把
    // 'setup' 複製進去再 trim，另一邊是單純刪掉收尾圍欄讓外面那個 'setup' 被吃
    // 進去），所以任何只看文件內容的判別式都分不開它們。這一格會叫，而它叫的
    // 那份文件確實跟一次真吞噬的結果一模一樣。
    //
    // 讀的時機：`blocks` 與 `lines` 都必須在呼叫 applyPatch()／
    // applyFullRender() 之前讀 —— applyFullRender() 的第一行就是
    // `docState.drawBlocks(j.blocks)`，applyPatch() 也在它那段 mutation window 之前把
    // `blocks` 換掉（docState.drawBlocks()，好在自己的 catch 裡回捲）。`lines`
    // 已經是這次 render 的輸入（rerenderAll() 送出去的 body 就是
    // `lines.join('\n')`），而上一份的 `lines` 是 `renderState.drawnLines`。
    const nowUnclosed = endsWithUnclosedFence(docState.lines, j.blocks);
    const swallowed = nowUnclosed && !renderState.drawnUnclosed &&
                      absorbedOutsideContent(renderState.drawnLines, docState.blocks,
                                             docState.lines, j.blocks,
                                             j.blocks[j.blocks.length - 1]);
    // v3.17.3 B10: read against the blocks the transient was placed among,
    // before applyFullRender() replaces them. A KEPT transient is a child the
    // last render did not draw and this render must put back, so this render
    // is always the full one (one that is not kept may go with a patch's span,
    // patchableDom()).
    const keptTransient = transientKeptThroughRender(editRange, isReconcile);
    const dom = (!keptTransient && editRange && window.md2docPatchmap && !renderState.partsAreSeeded) ? patchableDom() : null;
    // v3.51.0: the blocks the plan keeps though a number in them moved.
    const touched = new Map();
    const kept = dom && Array.prototype.filter.call(contentEl.children, (el) => el.hasAttribute('data-block-id'));
    let plan = dom
      ? window.md2docPatchmap.patchmap({
          touch: (i, k) => {
            const run = numberPatch(kept[i], renderState.drawnParts[i], j.parts[k], j.blocks[k]);
            if (run) touched.set(i, run);
            return !!run;
          },
          oldBlocks: docState.blocks, newBlocks: j.blocks,
          oldParts: renderState.drawnParts, newParts: j.parts, editRange: editRange,
        })
      : null;
    if (plan) plan = window.md2docPatchmap.cover(plan, dom.extras.map((x) => x.after), j.parts);
    if (plan) {
      const s = plan.replaceSpan;
      for (const i of touched.keys()) if (i >= s.oldStart && i <= s.oldEnd) touched.delete(i);
    }
    const ok = plan ? await applyPatch(j, plan, declaredRange, dom.extras.map((x) => x.el), touched)
                    : await applyFullRender(j, scrollY, declaredRange, keptTransient);
    // applyPatch() 與 applyFullRender() 今天都只回 true：applyFullRender() 全函
    // 式唯一的 return 就是尾端
    // 那個 `return true`，而 applyPatch() 要嘛回 true、要嘛在自己的 catch 裡
    // 把整件事交給 applyFullRender()。所以這道門今天不會擋下任何東西；它存
    // 在是為了把「render 沒套用成功就不要前進上面那些 lastRender* 狀態、也
    // 要為一次沒上畫面的編輯升起警告」這件事寫在這裡，而不是留給讀者去讀
    // 它們的本體。
    if (!ok) return false;
    // v3.24.0: the sidebar's outline follows the headings this render drew.
    scheduleOutlineRefresh(j.toc);
    // v3.15.0 T9 (D21): a render has landed, so a card a failed render raised
    // about an earlier state of the document is no longer true. Not for the
    // reconciliation redraw (R80): it lands no user commit, and the card is
    // the record of the one that failed.
    if (!isReconcile) dismissRenderFailureCard();
    // v3.14.0 T4: a render that leaves no block at all (the last one deleted)
    // is an empty document again, with a transient to type into.
    ensureEmptyDocTransient();
    // v3.40.0: the caption placeholders follow the blocks this render drew.
    drawCaptionSlots();
    numbersDrawn();
    // R77: `lines` is drawn; nothing dropped before this is owed a draw.
    renderState.landed({ lines: docState.lines, unclosed: nowUnclosed, depth: docState.stack.depth });
    // 升 banner 排在套用之後：套用是把新的 DOM 放上畫面那一步，警告的是使用
    // 者【現在看到的】那份文件。applyPatch()／applyFullRender() 自己不呼叫
    // showBanner()，所以這一句不會被同一次 render 裡的另一句蓋掉。
    if (swallowed) {
      showError(SWALLOW_MESSAGE, null, null);
      banners.activeBannerIsSwallow = true;   // 順序同 refuseStructuralListEdit()：
                                      // showBanner() 自己會把旗標歸零。
    } else if (!nowUnclosed) {
      // 圍欄補回去了（或者這次 render 之後文件本來就不是那個形狀）——
      // 警告已經不再是真的，收掉。見 dismissSwallowBanner() 的註解。
      dismissSwallowBanner();
    }
    return true;
  }

  // Incremental DOM patch: replace ONLY the middle span patchmap identified,
  // leaving every prefix and suffix node attached. Keeping those nodes in
  // place is the whole point — it is what preserves document.activeElement,
  // the caret offset, already-rendered mermaid/WaveDrom SVGs and the scroll
  // position across a commit.
  //
  // `declaredRange` arrives as a PARAMETER and is never re-read from
  // `pendingSelectionRange` here (controller ruling F2): rerenderAll() already
  // consumed that module-level slot before it even issued the fetch (see its
  // own comment for why it must be consumed that early), so re-reading it here
  // would always yield undefined and silently drop selection restoration on
  // every patched commit.
  // `extras` (v3.30.0): the id-less children patchableDom() allowed, all
  // inside the span; they go with it, as the full redraw would take them.
  // `touched` (v3.51.0): what brings a kept block whose number moved up to date.
  async function applyPatch(j, plan, declaredRange, extras, touched) {
    extras = extras || [];
    // 步驟 4 的五步。順序是 spec 決議 2(c) 定死的：
    //   1) 消費 pendingSelectionRange（已由 rerenderAll() 在 fetch 之前做掉，
    //      值以 declaredRange 參數傳進來——ruling F2）
    //   2) 組 <template> 並 armEditables(t.content) —— 唯一可以吃容器的一件事
    //   3) 移除 replaceSpan 節點、insertBefore 插入
    //   4) 重寫被保留後綴節點的 data-block-id
    //   5) rebuildBlockSelection(declaredRange) → __md2docInitDiagrams(contentEl)
    //      → __md2docRebindReader() → applySelectionClasses()
    //
    // Step 5's internal order matches applyFullRender()'s, deliberately:
    // rebuildBlockSelection() sits BEFORE the two `try`-swallowed rebind
    // blocks so a diagram-init throw can never skip it (applyFullRender()'s
    // own comment says exactly that). The brief's snippet listed the rebinds
    // first; its prose says to preserve the existing relative order, and the
    // prose is what is right — a selection silently lost on the render that
    // introduced the document's first mermaid fence is the failure it names.
    //
    // The snapshot is taken BEFORE any mutation: every index below
    // (`oldStart`..`oldEnd`, and the `oldEnd + 1` reference node) is an index
    // into the PRE-patch child list, which is what patchmap computed against.
    // contentEl's element children are the `.ed-block` parts, 1:1 and in
    // document order: lib/md2doc.js emits each part as a single
    // `<div class="ed-block" …>…</div>` (the only two emit sites) and the
    // client only ever assigns `parts.join('\n')` into contentEl. The chrome
    // is never a direct child — the ⠿ handle, the ＋ button and the gutter
    // menu go on a BLOCK (the "/" menu sits on document.body), and the
    // source-mode textarea is inserted as contentEl's SIBLING.
    //
    // Fix round 2: that is NOT unconditionally true between renders — four
    // list gestures mutate this child list directly. domMatchesLastRender()
    // (see its comment, at the top of this file) is what establishes the
    // property before we are called; it is a PRECONDITION of everything
    // below, not something this function re-derives.
    // v3.30.0: the real children only (an extra is not one of the render's
    // parts, and the plan's indices count parts).
    const children = Array.prototype.slice.call(contentEl.children)
      .filter((el) => extras.indexOf(el) < 0);
    // v3.2.1: 「被改寫區塊內的游標」焦點修復。動機來自 undo/redo 的量測——
    // undo/redo 並非普遍掉焦點：游標在被改寫區間【之外】時 activeElement /
    // 所屬 block / caret offset 全部存活（連一次讓自己 data-block-id 8→7 的
    // 結構性 undo 都扛得住）；只有游標落在被改寫區塊【內】才掉到 BODY，之後
    // 打字被靜默丟棄。所以判準是位置，不是操作種類，也完全不需要 op→block
    // 映射（實測 op.startLine 在 14 個實例中只有 4 個正確，對 move / insert
    // 都指向沒有擁有者的空行——該設計已退掉）。
    //
    // ⚠ 觸發面不是「只有 undo/redo」：任何一次 patch 只要聚焦的 block 落在
    // replaceSpan 內就會走到，fix round 1 的 review 點名了兩類非 undo 的呼叫者——
    //   * 一般的 burst 提交：endBurstWithoutResolve() 不 blur，焦點還留在那個
    //     即將被換掉的面上；
    //   * 帶 declaredRange 的批次結構操作：焦點坐在 `.ed-block` 外框上（roving
    //     tabindex）。
    // 這兩類上還原完之後常常會被下面 applySelectionClasses() 自己的
    // `focusEl.focus()` 立刻覆蓋掉（它把焦點搬回選取的 focus block），也就是多
    // 一趟 focus 往返而已；journey 案例 3 / 4 / 6 走的正是這些路徑，皆綠。
    //
    // 必須在 DOM 手術之前算：removeChild 之後 activeElement 已經是 BODY，
    // 而 `children` 是 patch 前的快照，也是 plan 的索引所指的那份清單。
    const focusedBlockEl = document.activeElement &&
      document.activeElement.closest ? document.activeElement.closest('.ed-block') : null;
    const ci = focusedBlockEl ? children.indexOf(focusedBlockEl) : -1;
    const cellAt = focusedBlockEl ? Array.prototype.indexOf.call(focusedBlockEl.querySelectorAll('.ed-wys-cell'), document.activeElement) : -1;
    const cellOf = (b) => b.querySelectorAll('.ed-wys-cell')[cellAt];
    const focusWasInSpan = ci >= 0 &&
      ci >= plan.replaceSpan.oldStart && ci <= plan.replaceSpan.oldEnd;
    // v3.4.0 (Task 7 item 1) — the raw-editor twin of applyFullRender()'s
    // v3.2.1 R2 `activeEditor = null` fix (see its comment), narrowed to the
    // one case that fix actually needs to cover here. That fix cannot be
    // copied verbatim: the whole point of the patch path is to let a raw
    // editor OUTSIDE replaceSpan survive (see "決議 3(1)" below) — nulling
    // activeEditor unconditionally here would re-orphan exactly the session
    // item1-scenarioB measured. The hazard is narrower: when activeEditor's
    // OWN block falls INSIDE replaceSpan, the removeChild loop below is
    // about to detach it out from under itself, and Chromium's synchronous
    // focusout for that detach finds `activeEditor` still set (commit()'s own
    // post-await `activeEditor = null` hasn't run yet — this render IS that
    // commit's own safeRerenderAll(), still in flight) — reentering
    // switchAwayFrom() -> resolveOpenSession() -> commitNow() a SECOND time.
    //
    // MEASURED (runs/task7-probe2-item1.js + task7-probe4-isolate.js, on a
    // 2nd-commit-in-session PATCH render that repairs a swallowed fence's
    // closing marker — the repair spawns a NEW block, same "衍生新 block"
    // shape the v3.2.1 R2 comment names): the reentrant commit() sees
    // `blocks` already reassigned to `j.blocks` (this function reassigns it
    // above, before the mutation below) — i.e. the block's NEW, shrunk
    // post-split range — but reuses `ta.value`, the STALE, un-shrunk text
    // that still carries the split-off tail. commitEdit() diffs that against
    // the (already-correct) `lines` and, since they no longer match, commits
    // a real op writing the stale tail-bearing text over the shrunk range —
    // duplicating the tail the FIRST (outer) commit had just placed in its
    // own new block a moment earlier. Three /api/render calls for one
    // Ctrl+Enter; the file gained a second 'Trailing paragraph text.'.
    // Nulling activeEditor here, before the mutation, for exactly the
    // falls-inside-replaceSpan case closes the hole the same way v3.2.1 R2
    // closed it for the fallback path, without touching the survives case.
    //
    // PRECONDITION worth stating explicitly: this can only fire on a PATCH
    // render, and patchmap() only runs on parts a render brought — the
    // very first commit of a session is ALWAYS a full render (see
    // applyRenderResult()'s own comment). So the defect does NOT reproduce
    // on a freshly opened document with no prior commit in the same
    // session; repairing a swallowed fence as literally the first edit
    // after page load is safe (fallback path). See task-7-report.md and
    // this fix's test scenario for the measured before/after.
    if (pageState.activeEditor && pageState.activeEditor.blockEl) {
      const aci = children.indexOf(pageState.activeEditor.blockEl);
      if (aci >= plan.replaceSpan.oldStart && aci <= plan.replaceSpan.oldEnd) {
        pageState.activeEditor = null;
      }
      // v3.30.0: an extra is taken away below, the same hazard.
      else if (extras.some((x) => x.contains(pageState.activeEditor.blockEl))) pageState.activeEditor = null;
    }
    // Fix round 1 (review Important 1): the blocks and the drawn parts are the JOIN KEY
    // between the module's model and the DOM, and they are overwritten BEFORE
    // the DOM is touched — armEditables() reads the new `blocks` (see its call
    // below), so the order is forced. That opens a window in which a throw
    // would leave the model describing a DOM that was never built: the
    // exception bubbles to safeRerenderAll()'s catch, the user is told "Your
    // edit was not applied", `false` comes back — and the NEXT commit then
    // diffs parts describing blocks that do not exist, so every index is
    // wrong and nothing reports it. Same silent-failure shape as ruling F4.
    //
    // applyFullRender() has no such window: its blocks / parts →
    // innerHTML → armEditables() order means the same throw leaves a
    // consistent "DOM swapped, just not armed" state that the next render
    // heals. So the patch path buys the equivalent guarantee explicitly:
    // capture, and put the whole mutation window in a try that rolls the two
    // back and lets the FALLBACK land the commit instead of losing it.
    const drawn = docState.drawBlocks(j.blocks);
    const partsBefore = renderState.drawParts(j.parts);

    try {
      // <template> 是刻意指名的，不是「隨便一種容器」：
      //   createDocumentFragment() + innerHTML  -> innerHTML 不存在，什麼都插不進去、不報錯
      //   Range.createContextualFragment()      -> 文件裡作者手寫的 raw <script> 每次 patch 重新執行
      // 暫存 <div> 也正確，只多一圈 child drain。
      const tpl = document.createElement('template');
      tpl.innerHTML = plan.replaceSpan.newParts.join('\n');
      // 必須在 blocks 已換成新陣列之後——armEditables 的 li 分支走
      // canWysiwygForLi → blockOwnsNoLine，那支讀的是模組層的 `blocks`；
      // 用舊陣列判斷會把一個「不擁有任何來源行」的 li 誤武裝成 contenteditable。
      //
      // ⚠ 只對新片段呼叫，永遠不要對被保留的前綴／後綴節點再跑一次：
      // armEditables 不是 idempotent（⠿ handle 與 ＋ button 是無條件
      // appendChild），double-arm 實測會變成 10 個 handle 而不是 5 個。
      armEditables(tpl.content);
      for (const run of touched.values()) run();

      // 保留節點永不 detach：只移除中段，其餘原地不動。
      // 不得用 replaceChildren() 或 remove-and-re-append 重建整份子節點列表——
      // 實測 detach 再插回同一位置會讓 document.activeElement 掉回 BODY。
      //
      // Fix round 1 (review, comment-only): this removes ELEMENTS, so the `\n`
      // TEXT nodes `parts.join('\n')` left between the removed blocks stay
      // behind. Harmless today — `contentEl.children` and allBlockEls()'s
      // querySelectorAll both skip text nodes, and nothing in this file reads
      // `contentEl.childNodes` — but it does mean `.content`'s child-NODE shape
      // after a patch differs from its shape after a full render, which would
      // matter to any future test that asserts on childNodes rather than
      // children.
      for (let i = plan.replaceSpan.oldStart; i <= plan.replaceSpan.oldEnd; i++) {
        if (children[i]) contentEl.removeChild(children[i]);
      }
      // v3.30.0: and the extras, as applyFullRender()'s innerHTML would. The
      // transient goes with its element, as it goes there (`transient = null`).
      for (const x of extras) {
        if (x.parentNode === contentEl) contentEl.removeChild(x);
        if (pageState.transient && pageState.transient.el === x) pageState.transient = null;
      }
      // 參考節點是「第一個被保留的後綴節點」。它在 children 快照裡的 index 是
      // oldEnd + 1，而且因為後綴從未被 detach，那個 object 現在仍在 DOM 裡。
      // 後綴為空時是 null，insertBefore(frag, null) 等同 append。
      const refNode = children[plan.replaceSpan.oldEnd + 1] || null;
      contentEl.insertBefore(tpl.content, refNode);   // fragment 會被排空並保序

      // 被保留的後綴節點的 data-block-id 已經過期（id 是位置序號）。
      // 前綴恆為 0：id 即索引，前綴在兩份陣列裡都佔 0..k-1。
      if (plan.idDelta !== 0) {
        const all = contentEl.children;
        for (let i = all.length - plan.keepSuffix; i < all.length; i++) {
          const el = all[i];
          const oldId = Number(el.getAttribute('data-block-id'));
          el.setAttribute('data-block-id', String(oldId + plan.idDelta));
        }
      }
      window.md2docPatchmap.syncListStarts(contentEl.children, j.parts);
    } catch (e) {
      // Roll the model back to what the (still-unmutated, or only partly
      // mutated) DOM last agreed with, then land the commit through the
      // fallback rather than losing it — applyFullRender() rebuilds .content
      // wholesale, so it is correct from a half-patched DOM too.
      //
      // ⚠ `window.scrollY` here does NOT violate ruling F3. F3 forbids
      // re-applying rerenderAll()'s STALE pre-fetch snapshot on the patch
      // path, because the patch path never collapses the scroll extent. This
      // is the CURRENT scroll position, read at this instant, handed to an
      // innerHTML swap that genuinely does collapse it. Different value,
      // different reason. Do not "correct" it to the `scrollY` parameter —
      // applyPatch() deliberately does not take one.
      docState.undrawBlocks(drawn);
      renderState.undrawParts(partsBefore);
      return applyFullRender(j, window.scrollY, declaredRange);
    }

    if (focusWasInSpan) {
      // 落在被置換區間內的游標，其節點已經被移除。把焦點放到對應的新節點
      // （夾在新中段的範圍內），caret 置尾。
      //
      // 位置刻意在 teardown 之前，而真正的機制是 fix round 1 的 review 查出來
      // 的這一條（第一版註解寫的「靠收尾那段焦點檢查認養」是錯的，那段在這條
      // 路徑上是死碼）：`surface.focus()` 會【同步】觸發 document 層那個委派的
      // focusin。undo() 早已 await 完 switchAwayFrom()，所以 `switching` 與
      // `currentBurst` 都是 null——focusin 的兩個 early-return 都不成立——而新
      // 節點在 insertBefore 之前就被 armEditables(tpl.content) 武裝過了，於是
      // startBurst() 當場就跑完。打字有人追蹤、Ctrl+S 才寫得進檔案（實測拿掉
      // 這一塊時 undo 之後打的字連磁碟都到不了）。收尾最後那段
      // `if (!currentBurst && …)` 的焦點檢查因此在這條路徑上恆為 false。
      //
      // 代價要說清楚：下面的 `burstSurvived` 是在這裡【之後】才求值的，所以在
      // 走到這一塊的 render 上，它量到的是「剛剛由還原開出來的那個 burst」，
      // 而不是它註解所寫的「patch 前就開著、而且面活過 patch」。受影響的是三個
      // 以它為閘門的收尾項：currentBurst 的 dispose、resetSelToolbarState()、
      // resetToolbarBlock()——三者都會改走 survived 分支。結果是好的（剛開的
      // burst 不被丟掉、startBurst() 剛掛上的 selectionchange listener 不被拆、
      // toolbarBlockEl 保住 focusin 剛設好的活節點），但那是巧合而不是設計，
      // 所以在 `burstSurvived` 那裡也留了一行對照註解。不搬 `burstSurvived`
      // 到還原之前，是刻意的取捨：搬了會讓剛開的 burst 先被 dispose 再由收尾
      // 重開一次，並把每次 undo 的工具列 degrade 原封不動地留著。
      // teardown 各項彼此的相對順序沒有被動到，**條件式**那一發 activeEditor
      // 歸零仍然在 DOM 手術之後求值——但這不再是這次 render 唯一可能歸零
      // `activeEditor` 的地方：v3.4.0 (Task 7 item 1) 在 DOM 手術**之前**另外
      // 補了一道 pre-mutation 的窄範圍歸零（見 `focusWasInSpan` 正下方那段
      // `if (activeEditor && activeEditor.blockEl) { … }`），只在
      // `activeEditor.blockEl` 落在 `plan.replaceSpan` 內時才提前清空。兩者
      // 不衝突（提前清過的話這裡條件式那段的 `activeEditor &&` 直接短路），但
      // 讀這段時不要再假設「這次 render 裡 activeEditor 的歸零只有一處、而且
      // 一定在 DOM 手術之後」。
      const newLen = plan.replaceSpan.newParts.length;
      if (newLen > 0) {
        // landing 恆落在新中段內：ci >= oldStart 保證非負，min() 夾住上界，
        // 而 patch 後的子節點是 prefix(keepPrefix) + 新中段(newLen) + suffix。
        // 零寬區間（insert，oldEnd === oldStart - 1）根本進不了 focusWasInSpan。
        const landing = plan.keepPrefix + Math.min(ci - plan.replaceSpan.oldStart, newLen - 1);
        const el = contentEl.children[landing];
        // A caption written above a table comes first of the two: a caret in a cell is not the
        // caption's. The caret's place in the cell is caretSettle()'s.
        const table = cellAt >= 0 && el && !cellOf(el) &&
          Array.prototype.slice.call(contentEl.children, plan.keepPrefix, plan.keepPrefix + newLen).find(cellOf);
        const surface = table ? cellOf(table) : el ? blockContentEl(el) : null;
        if (surface) {
          surface.focus({ preventScroll: pageState.historyRendersInFlight === 0 }); // a press elsewhere keeps its view
          pageState.patchLandedSurface = surface; // v3.18.2 K24
          try {
            const r = document.createRange();
            r.selectNodeContents(surface);
            r.collapse(false);
            const s = window.getSelection();
            s.removeAllRanges(); s.addRange(r);
          } catch (e) { /* best-effort，同 focusBlockAtLine 的處置 */ }
        }
      }
    }

    // ── teardown ────────────────────────────────────────────────────────
    // Controller ruling F1: the patch path runs the SAME teardown items
    // applyFullRender() runs, unconditionally and in the same relative order.
    // The rationale comments below are copied from applyFullRender() because
    // they document WHY each one exists; the one thing that differs is the
    // trigger — there the nodes were detached by the innerHTML replacement,
    // here they were detached by the removeChild loop above (or, for state
    // that points at a node in the KEPT span, they were not detached at all,
    // which is exactly why leaving the state standing is not automatically
    // safe either: `blocks` and every data-block-id under it just changed).
    //
    // Fix round 1 (review, comment-only) — the consequence a future change to
    // this list has to know about: the fallback's innerHTML replacement also
    // WIPES any uncommitted burst text, which is what keeps the DOM and
    // `lines[]` consistent when item 3 disposes the burst. The patch path
    // leaves that text sitting in a kept node while `currentBurst` has already
    // been disposed. Unreachable today — every call site goes through
    // switchAwayFrom() first, which is what applyFullRender()'s own comment
    // calls "technically unreachable" — but that is precisely what this
    // belt-and-braces teardown is insurance against, and on THIS path a future
    // call site that forgets switchAwayFrom() leaves text visible in the DOM,
    // absent from `lines[]`, with its undo history already disposed.
    //
    // Whatever editor (if any) was open a moment ago may have just been
    // detached by the span removal above — its own restore()/commit() never
    // ran, so it never got a chance to null this out itself. On the FALLBACK
    // path this is done unconditionally, which is what makes the undo/redo
    // lockout regression (see the `activeEditor` comment above) structurally
    // impossible even from a call site that forgets to call switchAwayFrom().
    //
    // ── Final review item 1 / 決議 3(1) 的 activeEditor 對稱項 ───────────
    // 決議 3(1) 的論證逐字適用在這裡，而它原本沒有被問過：fallback 之所以
    // 可以無條件歸零，是因為 `contentEl.innerHTML = ` 把每個節點都拔掉了
    // ——面也一起從螢幕上消失。patch 保留節點，而 openRawEditor() 的
    // `.ed-raw` 包裝是塞進**區塊自己**（`blockEl.innerHTML = '';
    // blockEl.appendChild(wrap)`），所以 contentEl 的子節點數與每一個
    // data-block-id 都沒有變、domMatchesLastRender() 照過、patch 照跑——
    // 落在前綴／後綴裡的 textarea 於是活過 patch，而這一行把它變成沒人
    // 追蹤的殭屍：switchAwayFrom() 再也看不到它，點開別處不會自動提交，
    // 而下一次任何 rerenderAll() 會把它連同未提交的文字一起蓋掉。
    //
    // 實測可達（scratchpad/item1-scenarioB.js，兩次 run 一致）。序列是
    // 「render 往返途中開一個 raw editor」，與決議 3(2) 為 currentBurst 記下
    // 的那條 race 同形，只是觸發點必須是**在 fetch 之前就 settle 掉
    // switchAwayFrom() 的**站點（undo()/redo()/changeHeadingDepth()…），
    // 因為 resolveBurst() 自己那條路徑把整個 render 關在 `switching` 的
    // single-flight 裡，反而把並行的點擊序列化掉：
    //   openRawEditor-entry   {blockId:'2', currentBurst:false, activeEditor:false}
    //   dispatch              {patch:true, keepPrefix:4, oldStart:4, oldEnd:4,
    //                          activeEditor:true, rawTextareas:1}
    //   patch-teardown        {activeEditor:true, activeEditorBlockAttached:true,
    //                          activeEditorBlockId:'2', rawTextareas:1}
    // 接著在存活的 textarea 裡打字、點到別的區塊、Ctrl+S：
    //   [after clicking away] {rawTextareas:1, rawValue:'…const LOST = 2;'}
    //   [file on disk]        '# Doc\n\nCode anchor.\n\n```js\nconst x = 1;\n```\n…'
    //   [LOST typing present in file?] NO — data loss
    // 螢幕上看得到，檔案裡沒有——與決議 3(1) 為 burst 記下的完全同一種缺陷。
    //
    // 判準與 burst 那項同形，而且必須同形：實測
    // `document.body.contains(activeEditor.blockEl)`，不得由 patchmap 的
    // index 算術推論。推論錯的代價是 activeEditor 指著已 detach 的節點，
    // 正好是上面那段「undo/redo lockout」在防的事——所以節點沒活下來時
    // 一律走原本的無條件歸零，lockout 仍然結構上不可能。
    //
    // 多一道 burst 不需要的閘門：burst 的 `blockId` 是唯一會 stale 的欄位，
    // 其餘都從新的 `blocks` 現查；openRawEditor() 的 session 則把
    // `blockId`/`startLine`/`endLine` 三個都閉包成常數，所以留下來之前要先
    // 讓它把三者從現在的 DOM 屬性與新的 `blocks` 重新推導成功
    // （reanchor()，見那裡的註解——推導不出來就退回歸零）。
    if (!(pageState.activeEditor && pageState.activeEditor.blockEl
        && document.body.contains(pageState.activeEditor.blockEl)
        && pageState.activeEditor.reanchor())) {
      pageState.activeEditor = null;
    }
    // §10-gap fix (review): same belt-and-braces reasoning for
    // `pristineInsert` — its window is meant to close via one of the
    // explicit resolution hooks (resolveBurst()/revertBurstAndEnd()/
    // revertTableBurstAndEnd()/cancelAndMaybeDiscard()) BEFORE any
    // rerenderAll() reaches here.
    //
    // Final review item 1, second half — 這一項**刻意沒有**跟著上面開例外，
    // 而且理由不是「到不了」：同一條 race 一樣到得了這裡。是這個狀態被
    // 這次 render 本身作廢了。`pristineInsert` 的整個意思是「undo stack 的
    // **最頂端**那一筆就是我這個插入 op」——discardPristineInsert() 走
    // `stack.discardTop()`（lib/editor/lineops.js），它無條件 pop 最頂端那筆
    // 並就地反轉，不驗證那筆是不是自己的。而任何走到 applyPatch 的 render
    // 都帶著一個 truthy 的 editRange，也就是**剛剛有一筆 op 被推上 stack**
    // （commitRangeEdit / commitBlockInsertion / undo()/redo() 的搬動）。所以
    // patch 之後把 `pristineInsert` 留著，等於讓之後任何一次「放棄這個空
    // 區塊」去 pop 並反轉**別人的**那一筆——那是比它要防的孤兒佔位區塊更
    // 嚴重的失敗。要讓這一項變成可以開例外，得先讓 discardTop() 認得 op
    // 的 identity（例如 discardPristineInsert() 記下 op 物件本身、pop 前先
    // 比對），在那之前無條件歸零就是正解。
    pageState.pristineInsert = null;
    // ── Task G / 決議 3：teardown 的三項例外 ─────────────────────────
    // 判準必須是「burst 的編輯面在 patch 之後仍然連在文件上」的**節點
    // identity 實測**，不得由 index 算術推論。推論錯的代價是 burst 指著已
    // detach 的節點——正是上面 activeEditor / toolbarBlockEl 那兩段註解在防的
    // 事，而且跳過 dispose() 時若節點其實已被換掉，會同時留下一疊
    // innerHTML 快照與一個閉包住 detached 節點的 captureFn。
    //
    // 為什麼只在 patch 路徑需要這個例外：fallback 的 `contentEl.innerHTML = `
    // 把每一個節點都拔掉，所以 12 項 teardown 把任何編輯面孤兒化都是安全的
    // （螢幕上也一併消失）。patch 保留前綴與後綴節點，所以同一套 teardown
    // 會把一個螢幕上還在、焦點還在的面變成沒人追蹤的殭屍。
    //
    // 三項例外各自留在原位 gate，不抄成一個 if 區塊：ruling F1 要求這 12 項
    // 的**相對順序**與 applyFullRender() 一致，把 resetSelToolbarState() /
    // resetToolbarBlock() 搬到第 3 項旁邊才是真的改了順序。條件只算一次，
    // 而且算在會動到 currentBurst 的那一項之前（算完才輪得到把它歸零）。
    // ⚠ v3.2.1 fix round 1：這個節點 identity 判準本身沒變，但它求值的時機
    // 現在落在上面那塊焦點還原【之後】。還原的 `surface.focus()` 在
    // switchAwayFrom() 已經結算完的路徑上（undo()/redo()）會【同步】開出一個新
    // 的 burst（見那裡的註解），所以在那種 render 上這裡量到的 true 說的是
    // 「現在有一個 burst，而且它的面在文件上」，不是「patch 前那個 burst 活下
    // 來了」。下面三個以它為閘門的項因此會走 survived 分支。實測（undo 走
    // patch 路徑）：收尾後工具列 disabled 停在 7/22，不是 resetToolbarBlock()
    // 跑過該有的 18/22 —— 也就是 resetToolbarBlock() 確實被跳過了，這是
    // burstSurvived 為 true 的直接證據。反過來，若還原當下 currentBurst 還沒被
    // 歸零（別條路徑），focusin 的 `if (currentBurst) return;` 會擋掉開 burst，
    // 這裡照舊量到「舊 burst 的面被拔掉了」＝false，收尾最後那段焦點檢查才是
    // 接手的人。兩種情形都不需要這一項改判準。
    const burstSurvived = !!(pageState.currentBurst && pageState.currentBurst.editEl
      && document.body.contains(pageState.currentBurst.editEl));
    // Task 2 (Phase 3): same belt-and-braces reasoning for the always-on
    // WYSIWYG burst — nulling here, not in resolveBurst(), is what keeps this
    // a single source of truth, mirroring activeEditor just above.
    // Task G: skipped when the burst's surface survived the patch — nulling it
    // there is what strands a live, focused, still-typeable surface with
    // nothing tracking it (the `input`/`focusout` handlers are both predicated
    // on `currentBurst.editEl === editEl`, and `focusin` only fires on
    // ENTERING, so focus that never left never reopens one).
    if (!burstSurvived && pageState.currentBurst) { pageState.currentBurst.history.dispose(); pageState.currentBurst = null; }
    // Task 5: the hover-edge insert bubbles and the row/column grip handles
    // are positioned against a specific table's geometry; a stale bubble left
    // visible (pointing at now-detached or re-rendered geometry) would
    // misbehave on the next click. hideTableGrips() clears their tracked
    // table/row/column references too.
    hideTableInsertBubbles();
    hideTableAddBars();
    hideTableGrips();
    reconcileCodeChips(); // v3.17.0 T3
    reconcileDiagramEditBtn(); // v3.17.0 T4
    reconcileImageToolbar(); // v3.17.0 T7
    reconcileSheetToolbar();
    // Task 4 fix (review finding): the SAME reasoning applies to the
    // selection toolbar and its document-level selectionchange listener.
    // Every call site today resolves the session via switchAwayFrom() first
    // (making this technically unreachable), but that safety depends on every
    // FUTURE call site remembering to — exactly how the Task 3 listener-leak
    // regression happened. resetSelToolbarState() is idempotent.
    // Task G: travels with the `currentBurst` exception above, and must. The
    // `selectionchange` listener it removes is attached by startBurst() /
    // startTableBurst() and by NOTHING else, so on a surviving burst whose
    // focus never leaves there is no later focusin to re-attach it — measured,
    // the floating selection toolbar and the fixed bar's five inline-format
    // buttons (which piggyback on that same listener, and which this version's
    // `hasSelection` wiring also rides) stay dead until the user clicks away
    // and back.
    if (!burstSurvived) resetSelToolbarState();
    // Task 6: same belt-and-braces reasoning again for the edge-click menu
    // and any in-flight row drag.
    hideTableEdgeMenu();
    cancelTeDrag();
    // S4 Task 2: same belt-and-braces reasoning for an in-flight ⠿ block drag —
    // the gesture's ordinal refers to a block index that this patch may have
    // just renumbered. Nothing was mutated by the drag, so there is nothing to
    // revert; the state simply must not survive the render.
    cancelBlockDrag();
    // Final-review Finding 5b (Important): the ⠿ gutter menu — toggleGutterMenu()
    // appends the ONE shared `gutterMenu` node as a CHILD of whichever block
    // it's open for, so a removed block took it away without its own close
    // path ever running. Left uncleared, `gutterMenuBlockEl` keeps pointing at
    // a detached node and the NEXT toggleGutterMenu() call on that same stale
    // reference would treat the menu as already open instead of opening fresh.
    // closeGutterMenu() is idempotent.
    closeGutterMenu();
    // v3.1.0 §4: and the SAME belt-and-braces reasoning one more time for the
    // toolbar's tracked block. `toolbarBlockEl` points INTO the subtree that
    // was just patched, and a detached node's getAttribute() still answers
    // perfectly happily: left standing, the bar would keep reporting the old
    // block's type/indent/heading depth and every button would act on a node
    // no click can ever reach again.
    // Task G: same exception, same reason — `toolbarBlockEl` is only ever
    // re-set on focusin / the click delegation, so clearing it under a burst
    // whose focus never leaves kills every block-dependent toolbar button until
    // the user clicks away and back (MEASURED on the smoke fixture: disabled
    // goes 7/22 -> 18/22, and nothing calls updateToolbar() again until the
    // next click). It has TWO further side effects (v3.2.1: the third was
    // preview mode's contenteditable re-arm, removed with the mode itself),
    // and both ride along safely: (1) updateToolbar() is re-derived from the
    // DOM on the next interaction; (2) closeToolbarMenu() — skipping it leaves
    // the H▾ dropdown standing across a patch, which is benign because
    // `toolbarMenuEl` is appended to document.body, not into a block, so the
    // patch never detaches it, and applyHeadingLevel() re-resolves through
    // liveToolbarBlock(), which self-heals a detached `toolbarBlockEl`.
    if (!burstSurvived) resetToolbarBlock();

    // Task G step 2: re-derive the surviving burst's `blockId` FROM THE DOM
    // ATTRIBUTE — never assign it independently.
    //
    // startBurst()/startTableBurst() derive `blockId` from
    // `blockEl.getAttribute('data-block-id')`, so on a kept node it is the
    // FIELD that goes stale, not the attribute: the id rewrite inside the try
    // above already renumbered every kept suffix node. bystanderCarryOver()
    // compares `String(currentBurst.blockId)` against a node's getAttribute()
    // result AS STRINGS; if the field and the attribute disagree in either
    // direction a dirty burst stops being excluded from the replay and the
    // replay overwrites the user's uncommitted typing. Hence the fixed order:
    // the patch rewrites the attribute first, this re-derives the field from
    // it. `blockEl` is `editEl.closest('.ed-block')` captured at burst-start
    // and, because `burstSurvived` measured `editEl` as still attached, it is
    // the same still-attached element.
    if (burstSurvived) {
      pageState.currentBurst.blockId = Number(pageState.currentBurst.blockEl.getAttribute('data-block-id'));
    }

    // S3 Task 5 (§4.4's ordered three steps): armEditables() above was step 1;
    // this is steps 2 and 3 — rebuild the member set from the declared (or
    // still-standing) LINE RANGE against the freshly built `blocks`. It sits
    // AFTER the unconditional teardown above so nothing there can null what it
    // just set, and BEFORE the two `try`-swallowed rebind blocks below so a
    // diagram-init throw can never skip it.
    //
    // Fix round 1 (review, ruling F3 amendment): there are TWO scroll sources
    // applyFullRender()'s `window.scrollTo(0, scrollY)` compensates, and only
    // one of them is absent here. The one F3 correctly ruled out is the
    // innerHTML swap collapsing the scroll extent — that cannot happen on this
    // path, and re-applying the stale pre-fetch snapshot would fight the
    // browser. The other is rebuildBlockSelection()'s own tail: it ends in
    // `focusEl.focus()`, which scrolls the focus holder into view (the comment
    // above applyFullRender()'s scrollTo says exactly this). That source is
    // very much still live here, so a keyboard-driven patched commit taken
    // while the block selection is scrolled off-screen would jump the viewport
    // where the fallback would not.
    //
    // Compensated precisely: read the CURRENT scroll position immediately
    // before, restore it immediately after, and only if the call actually
    // moved it. Never the pre-fetch `scrollY` — applyPatch() deliberately does
    // not take one.
    const scrollBeforeSelection = window.scrollY;
    rebuildBlockSelection(declaredRange);
    if (window.scrollY !== scrollBeforeSelection) {
      window.scrollTo(0, scrollBeforeSelection);
    }
    // 這三個都是 document-scoped，必須在插入之後、對整份文件跑：
    // __md2docInitDiagrams 的 WaveDrom 分支自述「has no per-root scoping API
    // — ProcessAll() always scans the whole document」，實測對 detached
    // fragment 呼叫時 mermaid 畫得出來但 WaveDrom 完全沒動。
    if (window.__md2docInitDiagrams) {
      try {
        window.__md2docInitDiagrams(contentEl);
      } catch (e) {
        // Never let a diagram-init throw break the rest of the editor.
      }
    }
    // v3.15.0 T4 (D12): a diagram whose engine the page did not load at
    // start (the document had none of that kind) fetches it now and is
    // drawn once it arrives — see ensureDiagramEngines().
    ensureDiagramEngines(contentEl);
    if (window.__md2docRebindReader) {
      try {
        window.__md2docRebindReader();
      } catch (e) {
        // Never let a reader-runtime rebind failure break block selection/save/undo.
      }
    }
    // v3.4.0 batch2 Task 6 fix round 1 (review F9): sibling to
    // __md2docInitDiagrams above, and for the same reason — the swap just
    // detached every node the multi-page drawio navigation was mounted on,
    // and nothing else in the tree re-creates it. Left unwired, a document
    // with a multi-page diagram loses that navigation permanently on the
    // user's FIRST edit commit of the session, which makes preserving the
    // reader's open page across a background re-bake largely academic.
    // Defined only when the document was multi-page at load time (the
    // lib/md2doc.js gate a byte-exact guard test pins), hence the check.
    if (window.__md2docInitDrawioSheetBar) {
      try {
        window.__md2docInitDrawioSheetBar(contentEl);
      } catch (e) {
        // Same contract as the two rebinds around it: never let a
        // navigation-rebuild failure break block selection / save / undo.
      }
    }
    // Fix round 1 (review, comment-only): whenever rebuildBlockSelection()
    // above does NOT take its early-return path it has already called
    // applySelectionClasses() once, via setBlockSelection()/
    // clearBlockSelection() — so on those renders this is a redundant SECOND
    // pass, costing one extra blur/focus round trip. It is kept unconditional
    // anyway, because the case where it is genuinely load-bearing is exactly
    // the case where rebuildBlockSelection() early-returns: a plain typing
    // commit with no selection anywhere, where nothing else would clear the
    // KEPT nodes' stale `.ed-selected`/tabindex.
    //
    // applySelectionClasses() 必須跑：它是 total 的（先把 `.ed-selected` 與
    // tabindex 從每一個區塊清掉再重套）。innerHTML 置換時代那份「保留節點的
    // 殘留 class 自動消失」的免費午餐在 patch 路徑沒有了。
    applySelectionClasses();

    // ── Task G step 3 / 決議 3(1)：patch 收尾的焦點檢查 ────────────────
    // endBurstWithoutResolve() 有 11 個呼叫點，全部在 render 之前，而
    // ⠿／＋／工具列的 mousedown 都無條件 preventDefault()——刻意的，好讓
    // 焦點留在 armed 面上（既有 runtime 測試斷言「⠿ 的 mousedown 不得 blur
    // 還開著的 dirty burst」）。今天安全只因為 innerHTML 置換把那個節點
    // 拔掉；patch 保留節點，就把「焦點還在、currentBurst 為 null」從邊角
    // 變成日常。那個狀態下：打字不被追蹤（input listener 以
    // currentBurst.editEl 為前提）、移開焦點什麼都不提交（focusout 同理）
    // ——螢幕上看得到，檔案裡沒有。
    //
    // 位置是刻意的：在 teardown 之後（這時 currentBurst 才真的歸零了），
    // 也在 rebuildBlockSelection() / applySelectionClasses() 之後——那兩支的
    // focusEl.focus() 可能把焦點搬到一個 `.ed-block` 上（那是真的移走了，
    // 不該重開 burst）。先開再讓它搬走只會多觸發一輪 focusout →
    // resolveBurst()。又因為 resetSelToolbarState() 已經跑完（!burstSurvived
    // 才會走到這裡），startBurst() 重新掛上的 selectionchange listener 不會被
    // 回頭拆掉。
    //
    // ⚠ 這一步會改動 switchAwayFrom() 的後置條件。resolveOpenSession() 解掉
    // currentBurst、await 完 render 之後就直接 return true，不再重檢；而工具列
    // 與 ⠿／＋ 的 mousedown 都 preventDefault()，焦點會留在原面上。所以這裡可能
    // 在那個被 await 的 render 裡重開一個 burst，讓 switchAwayFrom() 帶著一個
    // 開著的 session 回傳 true——它自己的 doc comment 說它是「單一、完整的
    // make it safe to proceed 閘門」。這是刻意的取捨：那個面上的鍵入沒人追蹤才是
    // 資料遺失，而重開的 burst 是乾淨的（original 就是當下的 innerHTML），
    // 下一次 focusout 會把它零編輯解掉。已知的一個後果是本輪修掉的那個：
    // openRawEditor() 原本只擋 activeEditor，於是它註冊 activeEditor 之後的
    // ta.focus() 會把這個 bystander burst 的 focusout 變成一次 switchAwayFrom()，
    // 連帶把剛開的 raw editor 一起收掉——見那裡的 Task G fix round 1 註解。
    // 任何新的「開一個 session 然後自己搬焦點」的路徑都要先解掉 burst。
    //
    // startBurst() 吃 editEl（`.ed-wys-armed` 本人）、startTableBurst() 吃 cellEl
    // （`.ed-wys-cell` 本人，它自己 closest('table')）——兩者都正好是
    // activeElement，所以直接傳。兩者都不呼叫 focus()，不搞 scrollIntoView，
    // 所以這裡**不需要** rebuildBlockSelection() 那種 scroll 補償。
    const ae = document.activeElement;
    if (!pageState.currentBurst && ae && contentEl.contains(ae)) {
      if (ae.classList.contains('ed-wys-cell')) startTableBurst(ae);
      else if (ae.classList.contains('ed-wys-armed')) startBurst(ae);
    }
    // Same tail as applyFullRender(): the dirty dot and the `true` that tells
    // every safeRerenderAll() caller the commit landed. Omitting either is the
    // exact silent-failure shape ruling F4 warns about — safeRerenderAll()'s
    // try/catch would swallow a throw and the DOM would still look right.
    reapDiagramPanel(); // T10: a panel this render took away is disposed here
    setDirty();
    return true;
  }

  async function applyFullRender(j, scrollY, declaredRange, keptTransient) {
    docState.drawBlocks(j.blocks);
    renderState.drawParts(j.parts);            // v3.2.0: 供下一次 patch 當 oldParts
    // v3.2.1 R2: 必須先於 innerHTML 寫入。這個寫入 detach 掉聚焦的 raw
    // textarea，同步 focusout 重入 switchAwayFrom() → resolveOpenSession() →
    // commitNow()，於是同一次編輯提交兩次（實測衍生新 block 時磁碟上文字出現
    // 兩次；停在同一個 block 內則第二次回 op === null 退化成取消，所以看不出來）。
    // On every swap: the open editor is detached without its own restore().
    pageState.activeEditor = null;
    contentEl.innerHTML = j.parts.join('\n');  // fallback 路徑用 join 還原
    // Task 2 (Phase 3): re-arm every WYSIWYG-eligible paragraph/heading (and
    // attach a ⠿ handle to every non-table block) in the freshly-swapped
    // DOM — see armEditables() below. Must run before anything else touches
    // the fresh nodes (diagram re-init, reader rebind, focus restoration).
    armEditables(contentEl);
    // §10-gap fix (review): same belt-and-braces reasoning for
    // `pristineInsert` — its window is meant to close via one of the
    // explicit resolution hooks (resolveBurst()/revertBurstAndEnd()/
    // revertTableBurstAndEnd()/cancelAndMaybeDiscard()) BEFORE any
    // rerenderAll() reaches here, since every one of those (or the
    // caller that triggered a DIFFERENT commit instead) already went
    // through switchAwayFrom() first. Reset unconditionally here too,
    // same "structurally impossible to leak" contract as activeEditor
    // just above — this call site is set strictly AFTER its own
    // insertBlockBelow() rerenderAll() awaits, so it can never clobber a
    // fresh assignment.
    pageState.pristineInsert = null;
    // v3.14.0 T1: the transient lived in the `.content` children the
    // innerHTML write above just replaced — every render drops it (D3),
    // except the one transientKeptThroughRender() kept (v3.17.3 B10).
    pageState.transient = null;
    if (keptTransient) restoreKeptTransient(keptTransient);
    // Task 2 (Phase 3): same belt-and-braces reasoning for the always-on
    // WYSIWYG burst — whatever block had one open a moment ago was just
    // detached by the innerHTML replacement above, so its own focusout
    // resolution never got a chance to null this out itself (this is
    // reached on the SUCCESS path of a commit that originated from the
    // burst itself, where resolveBurst() is still on the stack above this
    // rerenderAll() call — nulling here, not there, is what keeps this a
    // single source of truth, mirroring activeEditor just above).
    if (pageState.currentBurst) { pageState.currentBurst.history.dispose(); pageState.currentBurst = null; }
    // Task 5: same reasoning applies to the hover-edge insert bubbles —
    // whatever table they were positioned against a moment ago was just
    // destroyed by the innerHTML replacement above, so a stale bubble left
    // visible (pointing at now-detached geometry) would misbehave on the
    // next click. Reset unconditionally here too, same idiom as
    // resetSelToolbarState() below. Same reasoning for the row/column grip
    // handles — hideTableGrips() (page/table-edge.js)
    // clears their tracked table/row/column references too.
    hideTableInsertBubbles();
    hideTableAddBars();
    hideTableGrips();
    reconcileCodeChips(); // v3.17.0 T3
    reconcileDiagramEditBtn(); // v3.17.0 T4
    reconcileImageToolbar(); // v3.17.0 T7
    reconcileSheetToolbar();
    // Task 4 fix (review finding): the SAME reasoning applies to the
    // selection toolbar and its document-level selectionchange listener —
    // whatever WYSIWYG session was open a moment ago just got detached by
    // the innerHTML replacement above, so its cancel()/commit() never ran to
    // tear this down itself. Every call site today resolves the session via
    // switchAwayFrom() first (making this technically unreachable), but that
    // safety depends on every FUTURE call site remembering to — exactly how
    // the Task 3 listener-leak regression happened. Reset unconditionally here too, so a future call
    // site can never reproduce that failure mode for the toolbar either.
    // resetSelToolbarState() is idempotent (safe even when nothing was open).
    resetSelToolbarState();
    // Task 6: same belt-and-braces reasoning again for the edge-click menu
    // and any in-flight row drag — whatever table they referenced a moment
    // ago was just destroyed by the innerHTML replacement above.
    hideTableEdgeMenu();
    cancelTeDrag();
    // S4 Task 2: same belt-and-braces reasoning for an in-flight ⠿ block drag —
    // the innerHTML replacement above just detached every block the gesture's
    // ordinal refers to. Nothing was mutated by the drag, so there is nothing
    // to revert; the state simply must not survive the render.
    cancelBlockDrag();
    // Final-review Finding 5b (Important): same belt-and-braces reasoning
    // again for the ⠿ gutter menu — `toggleGutterMenu()` appends the ONE
    // shared `gutterMenu` node as a CHILD of whichever block it's open for
    // (see its own comment), so the innerHTML replacement above just
    // detached it (along with the block it was open on) without its own
    // close path ever running. Left uncleared, `gutterMenuBlockEl` keeps
    // pointing at a detached node: the NEXT toggleGutterMenu() call on that
    // same (now-stale) reference would incorrectly treat the menu as
    // already open (its `gutterMenuBlockEl === blockEl` toggle-closed
    // check comparing against a node no future click can ever produce
    // again) instead of opening fresh on whatever block is actually
    // clicked. closeGutterMenu() is idempotent (safe even when nothing is
    // open — same contract as resetSelToolbarState()/hideTableEdgeMenu()).
    closeGutterMenu();
    // v3.1.0 §4: and the SAME belt-and-braces reasoning one more time for the
    // toolbar's tracked block. The toolbar node itself is mounted on
    // document.body (see mountToolbar() below) precisely so the innerHTML
    // replacement above cannot destroy it — but `toolbarBlockEl` points INTO
    // the subtree that was just swapped, and a detached node's
    // getAttribute() still answers perfectly happily: left standing, the bar
    // would keep reporting the old block's type/indent/heading depth and
    // every button would act on a node no click can ever reach again. Zeroing
    // it re-derives the model's documented no-block state (undo/redo/outline/
    // preview stay live, everything else greys out) — the same contract
    // closeGutterMenu() above has, and idempotent for the
    // same reason.
    resetToolbarBlock();
    // S3 Task 5 (§4.4's ordered three steps): armEditables() above was step
    // 1; this is steps 2 and 3 — rebuild the member set from the declared (or
    // still-standing) LINE RANGE against the freshly built `blocks`, clear it
    // if that range no longer resolves, and give the focus endpoint a real
    // roving-tabindex holder. It sits AFTER the unconditional teardown above
    // so nothing there can null what it just set, and BEFORE the two
    // `try`-swallowed rebind blocks below so a diagram-init throw can never
    // skip it. It is also deliberately ABOVE window.scrollTo(): the .focus()
    // it ends in scrolls the holder into view, and the scroll restore below
    // is what puts the reader back where they were.
    rebuildBlockSelection(declaredRange);
    scrollPageTo(scrollY);
    if (window.__md2docInitDiagrams) {
      try {
        window.__md2docInitDiagrams(contentEl);
      } catch (e) {
        // Never let a diagram-init throw surface as an uncaught exception
        // that would break the rest of the editor (block selection, save,
        // undo).
      }
    }
    // v3.15.0 T4 (D12): the FIRST block of a diagram type the page never
    // loaded (the first ```mermaid fence in a document that had none at load
    // time) used to stay raw until a reload. Its engine is fetched now, once,
    // and the hook above runs again when it arrives.
    ensureDiagramEngines(contentEl);
    // Finding 4: reader-runtime features (TOC highlight / breadcrumb via the
    // IntersectionObserver, the zoom-resize scroll anchor's heading binary
    // search) all read heading nodes captured once at initial page load
    // (see lib/md2doc.js's reader-runtime <script>). The innerHTML swap
    // above just detached every one of those nodes. Sibling to
    // __md2docInitDiagrams above: re-query the live heading nodes and
    // rebind the observer onto them so those features keep working after a
    // commit instead of silently going dead.
    if (window.__md2docRebindReader) {
      try {
        window.__md2docRebindReader();
      } catch (e) {
        // Never let a reader-runtime rebind failure break block selection/save/undo.
      }
    }
    // v3.4.0 batch2 Task 6 fix round 1 (review F9): sibling to
    // __md2docInitDiagrams above, and for the same reason — the swap just
    // detached every node the multi-page drawio navigation was mounted on,
    // and nothing else in the tree re-creates it. Left unwired, a document
    // with a multi-page diagram loses that navigation permanently on the
    // user's FIRST edit commit of the session, which makes preserving the
    // reader's open page across a background re-bake largely academic.
    // Defined only when the document was multi-page at load time (the
    // lib/md2doc.js gate a byte-exact guard test pins), hence the check.
    if (window.__md2docInitDrawioSheetBar) {
      try {
        window.__md2docInitDrawioSheetBar(contentEl);
      } catch (e) {
        // Same contract as the two rebinds around it: never let a
        // navigation-rebuild failure break block selection / save / undo.
      }
    }
    reapDiagramPanel(); // T10: a panel this render took away is disposed here
    // v3.17.3 B10: last, after every teardown above (the burst one would
    // dispose the burst this focus opens).
    if (keptTransient && keptTransient.focused && pageState.transient === keptTransient.t) focusTransientStart(pageState.transient.el);
    setDirty();
    return true;
  }

  // ── v3.17.3 B10: which transient a render keeps ───────────────────────
  //
  // A render replaces every `.content` child, so it used to drop the
  // transient with them (D3). That took away the empty paragraph an Enter at
  // a block's start leaves ABOVE the caret as soon as the block below it was
  // committed: measured, Enter at `Omega.`'s start, type X, then ArrowUp —
  // the paragraph was gone and the caret landed in `Alpha.` at offset 1; a
  // click on it instead left focus on the body. This is the one rule for that
  // (Task 7's nested-list commit goes through it too): an EMPTY transient
  // whose whole neighbourhood above sits before the render's edit — the
  // edit starts at or below the first real block after it — is the same
  // element after the render, back after the block it followed (the lines
  // above the edit do not move, so that block keeps its start line), still
  // `transient`, and focused again if it had focus. Anything else is dropped
  // as before: a transient with text is committed by its own path, never
  // rendered over; an edit at or above it may have moved or removed the block
  // it follows; a reconciliation redraw restores no transient.
  // R29 (fix round 1): and only while the user is still at it — focus is in
  // the transient, or in the block right below it that this render commits
  // (the caret an Enter at that block's start left there; an ArrowUp held
  // behind the commit still has it there when this runs). A transient the
  // user has left (a press into another block) is not kept: it was never
  // written, so it goes as an empty transient that was left goes (D3), and
  // while one stands on screen outside the span a render replaces, that render
  // is a full one (patchableDom(), v3.30.0: before, every render was).
  //   → null, or { t, anchorLine, focused }; anchorLine null = top of
  //     `.content`.
  function transientKeptThroughRender(editRange, isReconcile) {
    const t = pageState.transient;
    if (!t || (t.writing && t.keepRow) || isReconcile || !editRange || !t.el.isConnected || t.el.parentNode !== contentEl) return null;
    if (!transientSurfaceEmpty(t.el) || transientIsOnlyBlock(t.el)) return null;
    const realSibling = (step) => {
      let n = step(t.el);
      while (n && !(n.classList.contains('ed-block') && n.getAttribute('data-block-id') !== null)) n = step(n);
      return n;
    };
    const belowEl = realSibling((n) => n.nextElementSibling);
    const below = blockRecOf(belowEl);
    if (!below || editRange.startLine < below.startLine) return null;
    const ae = document.activeElement;
    if (!ae || !(t.el.contains(ae) || belowEl.contains(ae))) return null;
    const aboveEl = realSibling((n) => n.previousElementSibling);
    const above = aboveEl ? blockRecOf(aboveEl) : null;
    if (aboveEl && !above) return null;
    return { t, anchorLine: above ? above.startLine : null, focused: t.el.contains(document.activeElement) };
  }

  // applyFullRender()'s half, against the new `blocks`: the element goes back
  // right after the block now starting at `anchorLine`. A block no longer
  // there leaves it dropped.
  function restoreKeptTransient(kept) {
    const el = kept.t.el;
    const after = kept.anchorLine === null ? null : blockElAtLine(kept.anchorLine);
    if (kept.anchorLine !== null && !after) return;
    if (after) after.parentNode.insertBefore(el, after.nextSibling);
    else contentEl.insertBefore(el, contentEl.firstChild);
    // M1 (fix round 1): `stayEl` is nulled, not re-pointed at the block now
    // below. burstUndo() reads it as "Ctrl+Z in that block takes the
    // transient away as the Enter's undo step", which holds only while
    // nothing has been committed since the Enter. This render committed
    // something (it has an editRange), so the next Ctrl+Z belongs to that
    // newer op; taking the older Enter's transient first would undo out of
    // order. The transient goes when it is left (D3).
    kept.t.stayEl = null;
    pageState.transient = kept.t;
  }

  return {
    domMatchesLastRender, applyRenderResult,
  };
}

return { create };

});
