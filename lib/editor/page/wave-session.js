'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageWaveSession` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageWaveSession = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The waveform editor on the page: the 編輯波形 button over a WaveDrom diagram, the editor opened
// over its block, each gesture written back as it is drawn, and the whole session taken back by
// one Ctrl+Z. The editor itself is lib/editor/wave-ui.js and the wave-*.js beside it.
//
// Document: blocks, lines, stack.
// State read: blockSelection.
// State written: waveUndoOffer, waveRedoOffer, waveUnwrittenEdit, waveSaveStatusSink.
// Gives: waveEditBtn, waveEditorIsModal, isSaveGesture, waveDiagramInside, openWaveEditor,
//   waveUndoOfferValid, waveRedoOfferValid, undoWaveSession, redoWaveSession, waveDiagramEl.
function create(page) {
  const {
    pageState, commitRangeEdit, shiftBlocksAfterBodyEdit, waveDiscardIsSafe, waveOfferHolds,
    waveRedoHolds, docState, baseTitle, switchAwayFrom, burstHasUncommittedEdit, documentIsDirty,
    setDirty, banners, showError, showNotice, showWaveNotice, safeRerenderAll, blockElById,
    openRawViaGutter, selectionFocusBlockEl, setBlockSelection, clearBlockSelection, blockRecOf,
    toolbarTopInset, historyRerender, SAVE_KEY_HINT, liveForPress,
  } = page;

  // ── v3.4.0 batch3 Task 6: the wavedrom editing surface ─────────────────
  //
  // Entry is a hover affordance over an already-rendered diagram, and the
  // affordance itself lives on document.body — not in .content. Everything in
  // .content is read back as this tab's own render (see `lastParts` above) and
  // the WYSIWYG path turns it into markdown, so a control parked in there would
  // travel into the user's file. The table grips already sit on body for the
  // same reason; this follows them rather than inventing a second policy.
  //
  // The block is NOT parsed here. Ruling P3-6 parses at Edit-click time, so a
  // document with forty diagrams pays nothing for thirty-nine of them, and a
  // block whose WaveJSON cannot be read still gets an editor — one that says
  // what the parser said and where — instead of a button that silently does
  // nothing.
  let waveDiagramEl = null;
  let waveEditor = null;
  // The seam Task 7 writes through: which block the open editor came from, and
  // the line range of the fence's BODY (the fence markers themselves are not
  // the editor's to rewrite). `lastGesture` is refreshed on every gesture, not
  // accumulated — wave-ui computes one patch per gesture precisely so a
  // write-back never has to replay a session's worth of them.
  //
  // Task 7's own fields, and why each is here rather than derived:
  //   ops        how many commits this session has pushed onto the document
  //              stack since it last stood at its opening bytes. The net-zero
  //              unwind (unwindWaveOps()) reverses exactly this many, and the
  //              close's toast counts them (spec 4.8: N 處修改).
  //   baseLines  `lines` as it stood when the editor opened, and
  //   baseBlocks `blocks` likewise. The net-zero unwind restores both BY
  //              VALUE instead of trusting the reversal's arithmetic to land
  //              back where it started; the two are the same answer, and one
  //              of them cannot be off by a line.
  //   baseSource the block body the store was opened over: what the net-zero
  //              unwind compares against, and what the whole-session undo
  //              after closing writes back (waveUndoOffer). The seam's own
  //              copy, never the store's rebased source (Rulings R16/R17).
  //   unwritten  this session has a gesture the file could not express (the
  //              document-level flag `waveUnwrittenEdit` is the same fact; the
  //              flag is what documentIsDirty() reads, this is what the
  //              session's own bookkeeping reads).
  //   baseDepth  how deep the document's undo stack was at open — the one
  //              baseline both of waveDiscardIsSafe()'s questions are asked
  //              against. See that function for the measured sequence that
  //              killed the arithmetic it replaces (fix 2 / MUST-FIX 1).
  //   baseRedoTail  the redo branch that existed before the session (fix 1 /
  //              F3). The session's first commit clears it like any other edit;
  //              a session that is unwound to nothing has to hand it back, or
  //              the user silently loses a redo to a document that ends up
  //              byte-identical.
  let waveSeam = null;
  // Gestures that arrived with no editor left to own them. Zero is the
  // invariant, not a tolerance: a paint that lands after the overlay came down
  // is one the user cancelled, applied to a store nobody can see. It used to be
  // reachable — an Escape pressed mid-drag left the drag armed and the document
  // listeners attached, so the eventual release still ran the paint. Counted
  // rather than merely guarded against, because "it cannot happen" is what the
  // last version of this said.
  let waveStrayGestures = 0;
  const waveEditBtn = document.createElement('button');
  waveEditBtn.type = 'button';
  waveEditBtn.className = 'ed-wave-edit-btn';
  waveEditBtn.textContent = '編輯波形';
  waveEditBtn.title = '用圖形介面編輯這張時序圖';
  waveEditBtn.hidden = true;
  document.body.appendChild(waveEditBtn);

  /**
   * Whether the wave editor is the modal surface right now.
   *
   * The one question every global handler in this file asks about it, and it is
   * deliberately a question about STATE and not about the event.
   *
   * The previous version asked "did this event land inside the overlay?", and
   * that cannot answer "who owns the screen" — the answer has to be true before
   * any event arrives. MEASURED: right after the overlay opens,
   * `document.activeElement` is `document.body`, so every key targeted body and
   * the editor behind the modal still owned it. Three things fell out of that
   * one wrong question: Ctrl+Z in the unreadable panel rolled back the markdown
   * document behind the modal, `Tab` was swallowed by the "nothing focused"
   * branch so none of the dialog's controls could be reached by keyboard, and
   * the block-selection delete path stayed live for a body target.
   *
   * A target test also means a LIST — one `closest()` per event someone thought
   * of — and `drop` was the one nobody thought of: a PNG dragged onto the panel
   * went into the document behind it. A state question has no list.
   *
   * client.js declares a function of the same name that asks this one: it is
   * hoisted, so the listeners registered far above can call it, and
   * `waveEditor` is initialised long before any event fires.
   */
  function waveEditorIsModal() {
    return waveEditor !== null;
  }

  /**
   * The one gesture the modal does not get to swallow.
   *
   * Kept beside the predicate rather than inlined at the call site, because
   * "which gestures the modal owns" is part of the same answer as "who owns the
   * screen", and the two belong in one place. Spelled exactly as the save branch
   * (in client.js, in the main `keydown` listener) so the two cannot drift into
   * disagreeing about what a save keystroke is: editing one predicate without
   * the other is exactly how the modal starts swallowing Ctrl+S again.
   *
   * ── Why this is the only exemption, as of v3.4.0 batch3 ─────────────────
   *
   * The question was asked of every branch of that listener rather than answered
   * for Ctrl+S alone, and the answer is recorded here so the next person adding
   * a global shortcut can see that it was asked:
   *
   *   - Everything about EDITING the document behind the modal — the toolbar's
   *     keyboard mode, block selection's Tab/Delete/Backspace, the burst
   *     short-circuits, undo/redo, Escape — is exactly what the modal is for.
   *     Those stay swallowed.
   *   - Escape, Tab and undo/redo are additionally CLAIMED by the overlay's own
   *     capture-phase handler, which stops them before they reach here, so the
   *     gate is their second line and not their first.
   *   - `Ctrl+P` / `Ctrl+F` / `Ctrl+A` / `F5` have no handler in this file at
   *     all, so the gate cannot swallow them: it is a bare `return` with no
   *     `preventDefault()`, and the browser's own behaviour is untouched.
   *   - `Ctrl+S` is the only global gesture this file implements that is not
   *     about the covered document. It is the reflex that protects work, the
   *     wave editor has nothing of its own to save in this task, and it is the
   *     only producer of the 409 that raises the disk-conflict banner.
   *
   * So: a new global shortcut added below the gate is DEAD while the overlay is
   * up. If it is about the document, that is correct. If it is not — a help
   * panel, a command palette, anything the user reaches for regardless of what
   * is on screen — it belongs in this function.
   */
  function isSaveGesture(e) {
    return (e.ctrlKey || e.metaKey) && !e.shiftKey && (e.key === 's' || e.key === 'S');
  }

  function hideWaveEditBtn() {
    // Already hidden is the overwhelmingly common case: this is called from a
    // CAPTURE-phase `mouseover` on the document (once per element the pointer
    // crosses) and a capture-phase `scroll` on the window (inner scrollers
    // included). Writing `hidden` unconditionally made every pointer move over
    // the page a DOM write on document.body's own subtree; the early return
    // makes both free.
    if (waveDiagramEl === null && waveEditBtn.hidden) return;
    waveDiagramEl = null;
    waveEditBtn.hidden = true;
  }

  function showWaveEditBtnFor(el) {
    // Same diagram, already showing: nothing to write. The listener that calls
    // this fires once per element the pointer crosses, and a diagram is a tree
    // of them.
    if (waveDiagramEl === el && !waveEditBtn.hidden) return;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return hideWaveEditBtn();
    waveDiagramEl = el;
    // v3.27.0 (7): on a register diagram the button opens its source.
    const reg = !!regWaveBlockOf(el);
    waveEditBtn.textContent = reg ? 'MD 原始碼' : '編輯波形';
    waveEditBtn.title = reg ? '編輯這張暫存器圖的原始碼' : '用圖形介面編輯這張時序圖';
    waveEditBtn.toggleAttribute('data-ed-wave-reg', reg);
    waveEditBtn.hidden = false;
    // Top-right of the diagram, nudged inside it so it never hangs over the
    // block gutter on the left or off the viewport on the right — and never
    // above the toolbar's own band, which would put this button UNDER the bar
    // (z-index 12 against 101) at every scroll position where the diagram's
    // top edge has gone past it. See `toolbarTopInset()` for the measurement:
    // the affordance was drawn, was invisible, was not clickable, and was the
    // feature's only entry point.
    waveEditBtn.style.top =
      Math.max(toolbarTopInset() + 4, r.top + 6) + 'px';
    waveEditBtn.style.left = Math.max(4,
      Math.min(r.right - waveEditBtn.offsetWidth - 6,
               window.innerWidth - waveEditBtn.offsetWidth - 6)) + 'px';
  }

  // The class the diagram init hook tags every rendered display div with; the
  // id prefix is the same signal for a page that predates the class.
  const WAVE_DIAGRAM_SEL = '.wavedrom-diagram, [id^="WaveDrom_Display_"]';

  // v3.27.0 (7): the block of a WaveDrom diagram whose source is a register
  // (`{ reg: [...] }`), or null.
  function regWaveBlockOf(diagram) {
    const blockEl = diagram && diagram.closest ? diagram.closest('.ed-block[data-block-id]') : null;
    const rec = blockEl ? blockRecOf(blockEl) : null;
    if (!rec || rec.endLine < rec.startLine) return null;
    const body = docState.lines.slice(rec.startLine, rec.endLine - 1).join('\n');
    return /^\s*\{\s*["']?reg["']?\s*:/.test(body) ? blockEl : null;
  }

  function waveDiagramAt(node) {
    if (node === null || node === undefined || typeof node.closest !== 'function') return null;
    return node.closest(WAVE_DIAGRAM_SEL);
  }

  /**
   * The rendered diagram INSIDE a block, if it holds one.
   *
   * `waveDiagramAt()` answers the pointer's question — "what is under this
   * element?" — by walking UP. The keyboard's question is the other direction:
   * the user is standing on a whole block and wants to know whether it is a
   * waveform. Same selector, deliberately shared, so the affordance a mouse
   * user gets and the one a keyboard user gets can never come to disagree
   * about which blocks are editable.
   */
  function waveDiagramInside(blockEl) {
    if (blockEl === null || blockEl === undefined ||
        typeof blockEl.querySelector !== 'function') return null;
    return blockEl.querySelector(WAVE_DIAGRAM_SEL);
  }

  document.addEventListener('mouseover', (ev) => {
    if (waveEditor !== null) return;
    const t = ev.target;
    if (t !== null && typeof t.closest === 'function' && t.closest('.ed-wave-edit-btn')) return;
    const diagram = waveDiagramAt(t);
    if (diagram === null) { hideWaveEditBtn(); return; }
    showWaveEditBtnFor(diagram);
  }, true);
  window.addEventListener('scroll', () => { if (waveEditor === null) hideWaveEditBtn(); }, true);

  // The fence BODY of one block: its source lines with the opening fence, and
  // the closing fence when there is one, taken off. An unterminated fence at the
  // end of the document has no closing line to drop, and dropping the last line
  // anyway would silently eat a cycle of the user's diagram.
  function waveBodyOf(block) {
    const src = docState.lines.slice(block.startLine - 1, block.endLine);
    let end = src.length;
    if (end > 1 && /^\s*(?:```+|~~~+)\s*$/.test(src[end - 1])) end--;
    return {
      text: src.slice(1, end).join('\n'),
      startLine: block.startLine + 1,
      endLine: block.startLine + end - 1,
    };
  }

  async function openWaveEditor(diagram) {
    // v3.27.0 (7): a register diagram (WaveDrom `reg`) is not a waveform the
    // editor can draw; its source opens in the raw box instead.
    const regBlock = regWaveBlockOf(diagram);
    if (regBlock) { hideWaveEditBtn(); await openRawViaGutter(regBlock); return; }
    const ui = window.md2docWaveUi;
    const mods = window.__md2docWave;
    // An older cached page that predates the injection must degrade to "the
    // button does nothing visible", never to a throw out of a click handler.
    if (!ui || !mods || !mods['wave-store.js'] || !mods['wave-codec.js'] ||
        !mods['wave-geometry.js'] || !mods['wave-draw.js'] ||
        !mods['wave-panels.js'] || !mods['wave-canvas.js']) return;
    if (waveEditor !== null) return;
    hideWaveEditBtn();
    // Spec section 6: no engine, no editor — a red card, never a blank canvas
    // and never a fallback drawing of our own (the engine IS the canvas).
    if (typeof WaveDrom === 'undefined' || WaveDrom === null ||
        typeof WaveDrom.RenderWaveForm !== 'function') {
      showError('波形引擎沒有載入，無法編輯', null, null);
      return;
    }

    // Settle the document BEFORE reading a single line out of it. An open
    // burst or block editor is committed here, deliberately in front of the
    // overlay rather than behind it: the commit rewrites `lines` and can
    // re-render `.content`, and a line range read before that is stale the
    // moment it is written. A standing block selection goes too — the wave
    // editor is about to take the keyboard, and a selection the user can no
    // longer see is a selection they cannot mean.
    // fix 2 (R2): the return value is not decoration. When it is false an editor
    // is still open BEHIND the overlay, and the session's own Ctrl+S — which
    // runs `switchAwayFrom().then(ok => ok && save())` — then commits it,
    // pushing a NON-wave op inside the session. That op breaks both of the
    // session's bookkeeping assumptions at once: `seam.ops` no longer counts the
    // top of the stack (so a discard would reverse somebody else's edit — now
    // caught by waveDiscardIsSafe()'s depth question), and its line delta would
    // be attributed to the wave block by settleWaveBlocks(), which is F2's own
    // failure shape through a door F2 did not close. Every other caller in this
    // file already treats false as "do not proceed"; so does this one.
    // Was the keyboard standing ON this block when the editor opened? Asked
    // BEFORE `switchAwayFrom()`, because that can re-render `.content` and
    // detach the very elements the question is about.
    //
    // A state question, not a「which device opened it」one: the keyboard entry
    // above always satisfies it, and so does a mouse user who selected the
    // block first and then pressed the affordance — in both cases the editor
    // is about to take a keyboard that was somewhere visible, and closing owes
    // it back. When it is false (the ordinary hover-and-click), the keyboard
    // was on `document.body` before the overlay opened and this changes
    // nothing about where it ends up.
    const cameFromBlockSelection = pageState.blockSelection !== null &&
      typeof diagram.closest === 'function' &&
      selectionFocusBlockEl() === diagram.closest('.ed-block');
    // That commit may redraw the diagram's block: it is found again, and the
    // caret it takes away is put back, for the editor to return to on close.
    const blockEl = await liveForPress(diagram.closest('.ed-block'), { keepCaret: true });
    if (!blockEl || waveEditor !== null) return;
    clearBlockSelection();

    const id = Number(blockEl.getAttribute('data-block-id'));
    const block = docState.blocks.find((b) => b.id === id);
    if (!block) return;
    const body = waveBodyOf(block);

    // The seam is written only once the editor really exists. createWaveEditor
    // can throw (the `.content` mount guard is a throw by design), and a seam
    // left standing with no editor behind it is a lie the next gesture would
    // read.
    let editor = null;
    try {
      editor = ui.createWaveEditor({
        document: document,
        host: document.body,
        source: body.text,
        // v3.6.0 Task 15: which block in this document the editor is over,
        // for the 匯出 filename (`exportName()` in wave-ui.js). The editor
        // cannot derive it — it is handed one block's TEXT and nothing about
        // where that text came from — and two diagrams in one document
        // exporting under the same filename is a silent overwrite in the
        // user's downloads folder.
        blockIndex: id,
        // …and the document's own name for the other half of that filename.
        // `baseTitle`, NOT `document.title`: this file owns the page title
        // while a session is open and writes the dirty marker into it
        // (`(documentIsDirty() ? '● ' : '') + baseTitle`, above). Handing over
        // the decorated title would land a user who has actually edited with
        // `●-doc-wave-1.svg`, and a user who has not with the clean name —
        // i.e. it would look right in exactly the case nobody exports in.
        // `baseTitle` is the title as it was before this file touched it,
        // which is md2doc's `path.basename(src, '.md')`.
        fileLabel: baseTitle,
        codec: mods['wave-codec.js'],
        geometry: mods['wave-geometry.js'],
        draw: mods['wave-draw.js'],
        panels: mods['wave-panels.js'],
        // The engine canvas (wave redesign Task 6a) and the theme API it
        // recolours with in dark (lib/theme/runtime.js).
        canvas: mods['wave-canvas.js'],
        theme: window.md2docTheme || null,
        // Task 10: the overflow rule's `suggestScale` (lib/wave-overflow.js),
        // for ⚙'s and the canvas chip's 「改每拍 K×」.
        waveOverflow: mods['wave-overflow.js'] || null,
        createStore: mods['wave-store.js'].createStore,
        // The store's own answer to「哪一條 lane 是哪一條」across one operation,
        // handed over rather than re-derived: the editor's cell cursor and its
        // selection are row indexes, and the patch planner reads the identical
        // function to decide which lane moved. Two implementations of that
        // question would let a mark paint one lane while the patch wrote
        // another.
        laneTrace: mods['wave-store.js'].laneTrace,
        wavedrom: (typeof WaveDrom !== 'undefined') ? WaveDrom : null,
        // Spec section 4.8's two message levels, on this page's own banner:
        // 'error' is the red card that stays, 'notice' the 4-second toast.
        notify: (level, text, action) => {
          const label = action && action.label ? action.label : null;
          const run = action && typeof action.run === 'function' ? action.run : null;
          if (level === 'error') showError(text, label, run);
          else showWaveNotice(text, label !== null && run !== null ? label : null, run);
        },
        // The file's save state for the editor's title bar; later changes
        // arrive through `waveSaveStatusSink` (setDirty()).
        saveStatus: () => ({ dirty: documentIsDirty() }),
        saveKeyHint: SAVE_KEY_HINT,
        onGesture: (info) => {
          if (waveSeam === null) { waveStrayGestures++; return; }
          waveSeam.lastGesture = info;
          writeWaveGestureBack(info);
        },
        onClose: () => {
          // Read the seam out and null BOTH before doing anything slow: the
          // predicate every global listener asks (`waveEditorIsModal()`) has to
          // answer "no" from this instant, and finishWaveSession() below awaits
          // a render. A seam still standing across that await is one a stray
          // late gesture could write through.
          const seam = waveSeam;
          waveEditor = null;
          waveSeam = null;
          pageState.waveSaveStatusSink = null;
          finishWaveSession(seam)
            // …and only then the keyboard, because the commit path RE-RENDERS
            // `.content` and every block element that existed when the overlay
            // was up is gone by the time that resolves. Focusing before the
            // render would put the cursor on a detached node — which is
            // `document.body` with extra steps.
            .then(() => { giveKeyboardBackToWaveBlock(seam); })
            .catch((err) => {
              console.error('md2doc: the wave editor could not settle its ' +
                'write-back', err);
            });
        },
      });
    } catch (err) {
      waveEditor = null;
      waveSeam = null;
      pageState.waveSaveStatusSink = null;
      throw err;
    }
    waveEditor = editor;
    pageState.waveSaveStatusSink = typeof editor.setSaveStatus === 'function' ? editor.setSaveStatus : null;
    waveSeam = { blockId: id, startLine: body.startLine, endLine: body.endLine,
                 lastGesture: null, ops: 0, unwritten: false,
                 blockStartLine: block.startLine, blockEndLine: block.endLine,
                 baseSource: body.text, baseLines: docState.lines, baseBlocks: docState.blocks,
                 baseDepth: docState.stack.depth, baseRedoTail: docState.stack.redoTail(),
                 reselect: cameFromBlockSelection };
    // A fresh session cannot inherit the previous one's unwritten work: that
    // session is over, and whatever it could not express went with it.
    pageState.waveUnwrittenEdit = false;
    // Nor the previous session's whole-session undo: a new session takes over
    // the block, and a Ctrl+Z after IT closes is about it alone.
    pageState.waveUndoOffer = null;
    pageState.waveRedoOffer = null;
  }

  // ── Task 7: one gesture, one write-back ────────────────────────────────
  //
  // Not one write-back per SESSION. Task 5 measured the store's refusal rate
  // climbing with the number of structural operations stacked up before a
  // patch is asked for — 8.0% at 1-3 operations, 17.0% at 1-6, and an
  // independently generated corpus agreed on the shape (6.6% / 18.8%). Those
  // refusals are correct; they are what replaced a class of silent corruption.
  // But a refusal the user meets at the END of a session is one they have to
  // bisect out of their own work, so the patch is computed and applied on the
  // gesture that caused it. wave-ui already computes exactly one patch per
  // gesture for this reason; this is the other end of that seam.
  //
  // Everything here goes through commitRangeEdit() — the same helper every
  // other structural gesture in this file commits through — so the write-back
  // lands on the document undo stack like any other edit. `lines` is never
  // written directly. Two things fall out of that for free and are load-
  // bearing, not incidental: `stack.dirtyDepth` counts the waveform (so the
  // title dot, the save button and the beforeunload guard all see it without
  // knowing what a waveform is), and a session that comes back to its opening
  // bytes can take its own ops back off the stack (unwindWaveOps()).
  //
  // What is deliberately NOT done here: re-rendering `.content`. The overlay
  // covers the document, a render replaces `.content` wholesale, and doing it
  // per paint would tear down and re-run WaveDrom on every gesture for a
  // picture nobody can see. `.content` therefore lags `lines` for exactly as
  // long as the modal is up, and the session's close settles it by rendering
  // (every route out of the editor keeps the drawing — spec section 4.8).
  function writeWaveGestureBack(info) {
    const seam = waveSeam;
    if (seam === null || !info || !info.patch) return;
    if (info.patch.ok !== true) {
      waveRefuseGesture(seam, info.patch.reason);
      return;
    }
    const result = commitRangeEdit(docState,
      seam.startLine, seam.endLine, info.patch.text);
    if (result.op === null) {
      // `commitRangeEdit()` returns `op: null` for two different reasons, and
      // only one of them is "nothing to do": text that is already
      // byte-identical, and — tagged `refused` — a line range it will not touch
      // at all (an inverted one, i.e. a block that owns no source line).
      //
      // The `refused` arm is DEFENSIVE and is not known to be reachable from
      // here (fix 2 / R3, correcting an earlier claim that it was): the only
      // inverted seam this path can build comes from `waveBodyOf()` on an empty
      // fence body, and an empty wavedrom fence renders no `.wavedrom-diagram`,
      // so there is no hover affordance and no session. It is handled anyway
      // because the cost of being wrong about that is the silent drop this
      // whole layer exists to prevent, and the cost of the branch is three
      // lines.
      //
      // fix 1 (F6): the sentence that stood here said this branch catches "an
      // edit and its inverse inside one session". Re-derived, that is false
      // under per-gesture write-back — `lines` already holds the forward edit,
      // so the inverse produces a patch that DIFFERS from the current bytes and
      // pushes a real second op (MEASURED: paint then the overlay's own undo
      // gives `ops` 1 → 2, not `op === null`). The net-zero session is handled
      // further down instead, by unwinding the ops rather than by never having
      // pushed them.
      if (result.refused) {
        waveRefuseGesture(seam,
          '這個區塊的行範圍不合法（' + result.refused + '），所以沒有東西可以改');
        return;
      }
      seam.unwritten = false;
      pageState.waveUnwrittenEdit = false;
      setDirty();
      return;
    }
    docState.lines = result.lines;
    // `blocks` is deliberately left alone until the session settles.
    // commitRangeEdit()'s shift anchor is the last block ENDING at or before
    // the edited range, and this range is the fence's BODY — strictly inside
    // the code block — so the anchor is the block BEFORE it and the shift would
    // move the wavedrom block's own startLine, which did not move. Leaving
    // `blocks` at its opening value keeps it merely STALE (every id present,
    // every span the one `.content` was rendered from) instead of wrong, and
    // nothing reads it while the modal owns the screen.
    //
    // fix 1 (F2): "the close settles it" is now true on BOTH close paths, not
    // only the one where the render succeeds — see settleWaveBlocks().
    seam.ops++;
    seam.endLine = seam.startLine + info.patch.text.split('\n').length - 1;
    seam.unwritten = false;
    pageState.waveUnwrittenEdit = false;
    // fix 1 (F5): a session that has come back to the bytes it started from
    // takes its own ops off the stack again, so the dirty dot goes out instead
    // of standing for the rest of the session over a byte-identical file.
    // MEASURED before this: paint, then the overlay's own undo — the document
    // was back to the original and the title stayed `● doc` permanently.
    if (bodyNow(seam) === seam.baseSource) unwindWaveOps(seam);
    setDirty();
  }

  /** The block body as `lines` holds it right now. */
  function bodyNow(seam) {
    return docState.lines.slice(seam.startLine - 1, seam.endLine).join('\n');
  }

  /** One refusal, recorded and raised. The only producer of `waveUnwrittenEdit`. */
  function waveRefuseGesture(seam, reason) {
    // A refusal is not papered over and not rolled back. This raises it as a
    // banner naming the lines it could not write, and waits for the user to
    // acknowledge it.
    //
    // v3.6.0 Task 16 fix round 2 (N1) withdraws the reason that used to stand
    // here — "wave-ui has already said so on the status line, which is where
    // the user's eyes are, but a status line is not a decision". wave-ui does
    // write the reason there (`afterStoreMoved`'s
    // `這個改動沒辦法只改幾個位元組寫回去：…`), but that line is ONE
    // `role="status"` string and the next thing the same gesture says
    // replaces it. MEASURED on the journey fixture: the fourth Alt+↑ of the
    // Task 16 scenario refuses — "the value at [\"signal\"] is or contains an
    // object, so replacing it would re-serialise part of the document's
    // structure…" — and `moveSelectedLane`'s landing line
    // (`搬動的 lane 落在群組「bus」裡`) is written straight after it, so the
    // sentence the user is left looking at reads like success.
    //
    // That is a FAMILY, not one caller: `addLaneFromToolbar` and 複製 have
    // written over the same refusal since before Task 16, and the rail's drag
    // drop announced nothing at all (since v3.13 the ⠿ grip's drop goes
    // through `moveLaneTo`, which says where the lane landed). Re-ordering those says is behaviour, and
    // it is parked as a next-version follow-up rather than done here. So the
    // banner below is not a nicety layered on a status line that already said
    // it — it is the only part of the refusal that cannot be clobbered.
    seam.unwritten = true;
    pageState.waveUnwrittenEdit = true;
    setDirty();
    showWaveRefusal(seam, reason);
  }

  /**
   * Take this session's own commits back off the document stack — bytes, stack
   * depth and redo branch — and say whether that was possible.
   *
   * What it does NOT give back is the SAVE MARKER. `push()` invalidates that
   * when history diverges past it, and a withdrawal cannot un-invalidate: the
   * ops that produced the saved bytes are gone from this stack whether or not
   * this session later changed its mind. MEASURED: edit, commit, Ctrl+S,
   * Ctrl+Z, open the editor, paint once, Escape, Ctrl+Y — the session is fully
   * withdrawn and the document is byte-identical to disk, and `●` still stands
   * until the next Ctrl+S. That is over-warning, which is the safe direction
   * and is deliberately not traded for a marker that could be wrong in the
   * other one.
   *
   * Returns false when it was NOT — see waveDiscardIsSafe() for the two
   * questions that decide it and for why neither is arithmetic over the dirty
   * depth any more. When it answers false a Ctrl+S landed in the middle (the
   * one gesture the modal deliberately does not swallow), or something other
   * than this session pushed, and `discardTop()` must not run: it would either
   * destroy the state disk was written from, or reverse somebody else's edit.
   *
   * The caller decides what to do about a false; this function never leaves the
   * stack half-unwound.
   */
  function unwindWaveOps(seam) {
    if (seam.ops === 0) return true;
    if (!waveDiscardIsSafe(docState.stack, seam)) return false;
    for (let i = 0; i < seam.ops; i++) {
      if (docState.stack.discardTop(docState.lines) === null) break;
    }
    // fix 1 (F3): the session's first commit cleared the redo branch that
    // existed before it, and `discardTop()` has no way to put that back. A
    // session that is being withdrawn has to, or the comment below would be
    // claiming something that is measurably false.
    docState.stack.setRedoTail(seam.baseRedoTail);
    // Restored BY VALUE rather than from discardTop()'s own returned arrays:
    // the two are the same answer, and only one of them can be off by a line.
    // discardTop() is still called for every op, because popping the stack is
    // the half `baseLines` cannot do.
    docState.lines = seam.baseLines;
    docState.blocks = seam.baseBlocks;
    seam.ops = 0;
    seam.endLine = seam.startLine + seam.baseSource.split('\n').length - 1;
    return true;
  }

  /**
   * Make `blocks` agree with `lines` from the session's own arithmetic.
   *
   * Only ever needed because the session defers the block map to one render at
   * the end, and that render can fail. See shiftBlocksAfterBodyEdit()'s own
   * comment for what a stale `blocks` costs.
   */
  function settleWaveBlocks(seam) {
    docState.blocks = shiftBlocksAfterBodyEdit(seam.baseBlocks, seam.blockId,
      docState.lines.length - seam.baseLines.length);
  }

  /**
   * Say, visibly, that a gesture could not be written — and name where.
   *
   * The status line inside the overlay already says it, and that is not
   * enough: a status line is read while you are looking for it, and this is
   * the one message in the feature that means "what you are looking at is not
   * what the file has". So it is raised as a banner — the same `.ed-conflict`
   * layer the disk-conflict notice uses, which is already painted ABOVE the
   * modal and already inside the dialog's focus trap (see `modalRoots()` in
   * wave-ui.js), so it is both visible and Tab-reachable without this having
   * to invent a second modal layer.
   *
   * Nothing is rewritten and nothing is rolled back: `store.toPatch()`'s
   * refusal travels to the user unchanged, which is what the whole codec layer
   * exists to make possible.
   *
   * ── One coordinate, in the frame the user is looking at (fix 1 / F4) ─────
   *
   * The first cut named two: the block's current document line range, and a
   * line number taken from `rewroteRange`'s offsets. The second was mapped
   * through the store's own `sourceText` — the body AS IT WAS WHEN THE EDITOR
   * OPENED, which is the only frame those offsets are exact in, since the store
   * is created once per session. That mapping was right and the REPORTING was
   * wrong: nothing in the sentence said the number belonged to a snapshot.
   * MEASURED after a rename plus two lane-adds — the banner said 「這個區塊自己的
   * 第 2 行」, which was the `clk` lane at open and is the just-added lane in the
   * file the user now has, with `clk` one line further down. A user who counts
   * two lines into the range the same sentence just gave them lands on the
   * wrong lane.
   *
   * It is dropped rather than labelled. A number that needs a paragraph of
   * frame-of-reference to be safe is not a coordinate, and the store's own
   * `reason` already names the path it is about — which is the thing that
   * survives a body whose line count has moved.
   */
  function showWaveRefusal(seam, reason) {
    const range = seam.startLine === seam.endLine
      ? ('第 ' + seam.startLine + ' 行')
      : ('第 ' + seam.startLine + '–' + seam.endLine + ' 行');
    // 知道了 is the confirmation the refusal waits for, and it is a SECOND
    // button rather than a relabelled ✕: the ✕ on this banner means the same
    // thing, but a dismiss glyph reads as "hide this" and the whole point of
    // this banner is that the user has registered what it says. Acknowledging
    // deliberately does NOT clear `waveUnwrittenEdit` — the work is still
    // missing from the file after the user has read about it, and the dirty
    // net is about the work, not about the notice.
    let el = null;
    el = showError(
      '這個改動沒辦法只改幾個位元組寫回檔案，所以【沒有】寫回去 —— 編輯器上看到的' +
      '比檔案裡多一步。受影響的是這個 wavedrom 區塊的內容，' + range +
      '（不含前後兩道圍欄）。原因：' + reason,
      '知道了',
      () => {
        if (el === null) return;
        el.remove();
        // Scoped to OUR element: a newer banner may have replaced this one on
        // screen between the refusal and the acknowledgement, and taking that
        // one down would hide something the user has not read.
        if (banners.activeBanner === el) {
          banners.activeBanner = null;
          banners.activeBannerIsRefusal = false;
          banners.activeBannerIsSwallow = false;
          banners.activeBannerIsKeynavExit = false;
        }
      });
  }

  /**
   * Give the keyboard back to the block the editor was opened over.
   *
   * v3.3.0's backlog had FOUR accessibility defects and this batch produced two
   * more, all of them the same sentence: a gesture ended and left
   * `document.activeElement` on `document.body`, where the user can see
   * nothing, Tab is deliberately swallowed, and the next Backspace means
   * whatever the last selection meant. The wave editor is the biggest surface
   * in the product to close, so it is the worst place to end there.
   *
   * The mark it leaves is a single-block SELECTION and not a bare `.focus()`,
   * because a bare focus is invisible: `.ed-block.ed-selected:focus` has
   * `outline: none` and the TINT is this editor's affordance for「鍵盤在這裡」
   * (see that rule's own comment in lib/md2doc.js). It also puts the user back
   * exactly where the keyboard entry above starts from, so Enter re-opens the
   * editor they just left.
   *
   * Scoped to `seam.reselect` — the sessions that took a keyboard which was
   * standing somewhere visible. A hover-and-click session is not made worse by
   * this and is not given a selection it never asked for.
   */
  function giveKeyboardBackToWaveBlock(seam) {
    if (seam === null || seam === undefined || seam.reselect !== true) return;
    // Resolved by id against the CURRENT map: the commit path has re-rendered
    // and re-numbered by now, and settleWaveBlocks() has already moved the
    // session's own line arithmetic into `blocks`. A block that is no longer
    // there (a render that failed and left the map short) simply gets nothing —
    // guessing at a neighbour is how a keyboard ends up selecting a block the
    // user never pointed at.
    const b = docState.blocks.find((x) => x.id === seam.blockId);
    if (!b || !blockElById(seam.blockId)) return;
    setBlockSelection({ anchorLine: b.startLine, focusLine: b.startLine });
  }

  /**
   * Settle a wave session that has just gone off screen.
   *
   * Every route out of the editor — ✕, 完成, Esc — keeps the session (spec
   * section 4.8): each gesture was committed as it was drawn, so all that is
   * left is the one render `.content` has been waiting for, and the offer
   * that lets the next Ctrl+Z take the whole session back at once.
   */
  async function finishWaveSession(seam) {
    if (seam === null) return;
    if (seam.unwritten) {
      // Kept, with a hole in it. The user is told once more on the way out,
      // because the status line they were reading has just been removed from
      // the screen along with the rest of the dialog.
      showError(
        '這次波形編輯有一個改動沒辦法寫回檔案，它沒有留下來 —— 檔案裡是其餘' +
        '寫得回去的部分（這個區塊的內容在第 ' + seam.startLine + '–' +
        seam.endLine + ' 行）。',
        null, null);
      pageState.waveUnwrittenEdit = false;
      setDirty();
    }
    // Nothing written (or the drawing came back to its opening bytes, which
    // unwound the ops): no render, no toast, no offer.
    if (seam.ops === 0) return;
    // fix 1 (F2): `blocks` is settled from the session's own arithmetic BEFORE
    // the render, not instead of it. A successful render overwrites it with the
    // server's own map a moment later; a FAILED one — which this path
    // deliberately does not roll back — leaves this value standing instead of a
    // map addressing a document that no longer exists. It also closes the
    // window in which the overlay is reopened while the settling render is
    // still in flight, which reads `blocks` through waveBodyOf().
    settleWaveBlocks(seam);
    // The one render this session pays for. `.content` has been lagging
    // `lines` since the first gesture; this is where it catches up.
    // fix 1 (F7): the delta is the session's real line-count change, not 0.
    // Advisory today (patchmap() reads only its truthiness), wrong regardless.
    const editRange = { startLine: seam.startLine, endLine: seam.endLine,
                        delta: docState.lines.length - seam.baseLines.length };
    const ok = await safeRerenderAll(editRange);
    if (!ok) {
      // Deliberately NOT rollbackFailedRender(). Every other commit in this
      // file rolls back a failed render because the edit it is undoing is one
      // keystroke; this one can be ten minutes of drawing, and rerenderAll()'s
      // failure is a round trip to /api/render, not a refusal of the edit. The
      // work stays in `lines` — dirty, saveable with Ctrl+S, and recoverable by
      // an ordinary Ctrl+Z — and the banner is corrected, because
      // rerenderAll()'s own 'Your edit was not applied' would be false here.
      //
      // What makes that safe is settleWaveBlocks() above: keeping the work is
      // only defensible while `blocks` still addresses the document that holds
      // it. Losing a session is bad; silently corrupting the document the user
      // keeps editing afterwards is worse, and before fix 1 this path risked
      // both at once.
      showError(
        '畫面沒有重畫成功，但你畫的波形還在文件裡（按 Ctrl+S 可以存檔，' +
        'Ctrl+Z 可以撤銷）。', null, null);
    }
    // Wave redesign Task 11: the whole-session undo offer (see waveUndoOffer's
    // own comment). Made AFTER the render rather than before it: an offer used
    // while the close render is still in flight would start a second render
    // racing this one. `lines` does not move across a render, so this is the
    // array the close left either way. The keyboard's way in is Ctrl+Z (spec
    // section 7.3: the keyboard goes back to the block, not to the toast); the
    // toast's 整段復原 is the pointer's.
    //
    // Ruling R24: the offer pops the session's own entries, so it is made only
    // when they are exactly the top `ops` of the stack. When they are not
    // (nothing known reaches that today), the close still says what changed,
    // without promising a one-step undo it could not keep.
    pageState.waveRedoOffer = null;
    if (docState.stack.depth === seam.baseDepth + seam.ops) {
      pageState.waveUndoOffer = { blockId: seam.blockId, startLine: seam.startLine, endLine: seam.endLine,
                        baseSource: seam.baseSource, baseDepth: seam.baseDepth,
                        lines: docState.lines, depth: docState.stack.depth, count: seam.ops };
      showWaveNotice('波形已更新（' + seam.ops + ' 處修改）· Ctrl+Z 整段復原', '整段復原',
        () => { revertWaveSessionFromToast(); });
    } else {
      showWaveNotice('波形已更新（' + seam.ops + ' 處修改）', null, null);
    }
  }

  /** Whether the closed session's whole-session undo still describes the document. */
  function waveUndoOfferValid() {
    return waveOfferHolds(pageState.waveUndoOffer, { lines: docState.lines, depth: docState.stack.depth, burstOpen: burstHasUncommittedEdit() });
  }
  /** Whether the stack still stands where the whole-session undo left it, so
   *  Ctrl+Y can re-apply the session as one step. */
  function waveRedoOfferValid() {
    return waveRedoHolds(pageState.waveRedoOffer, { depth: docState.stack.depth, tail: docState.stack.redoTail(), burstOpen: burstHasUncommittedEdit() });
  }

  /**
   * The toast's 整段復原: the same step as Ctrl+Z, but only while the offer
   * still holds. A press on a toast that outlived its offer must not fall
   * through to an ordinary undo of somebody else's edit. An open editor is
   * committed first, exactly as undo() does (Ruling R25).
   */
  async function revertWaveSessionFromToast() {
    if (!(await switchAwayFrom())) return;
    if (!waveUndoOfferValid()) {
      pageState.waveUndoOffer = null;
      showNotice('文件在關閉後又改過了，整段復原已經失效；請用 Ctrl+Z 一步一步退');
      return;
    }
    const offer = pageState.waveUndoOffer;
    pageState.waveUndoOffer = null;
    await undoWaveSession(offer);
  }

  /**
   * Spec section 4.8 / Ruling R24: take the closed session back as ONE user
   * step by popping its own `count` entries off the document stack, then
   * render once.
   *
   * A pop, not a commit. The first cut wrote the opening body back as an
   * ordinary commit, and the stack then ping-ponged: the next Ctrl+Z popped
   * that commit and the whole drawing came back, so an edit made before the
   * session was count + 3 presses away. Popping keeps the stack linear (the
   * next Ctrl+Z is whatever came before the session), the save marker honest,
   * and Ctrl+Y re-applies the same entries (redoWaveSession()).
   *
   * Why popping exactly `count` entries is the session: the caller has checked
   * the offer holds (`lines` is still the array the close left and the stack
   * the depth it left), and the offer was only made when that depth was
   * `baseDepth + ops`. The opening body is still checked after the pops — a
   * gesture that ever wrote other than one entry would show up there — and a
   * mismatch puts the entries back and says so instead of writing anything.
   *
   * Returns 'done', 'refused' (nothing changed; already said) or 'missing'
   * (the block is not in the map; said, and the caller undoes one step as
   * usual).
   */
  async function undoWaveSession(offer) {
    const b = docState.blocks.find((x) => x.id === offer.blockId);
    if (!b) {
      showNotice('找不到剛才編輯的那張波形，沒辦法整段退回；這一下 Ctrl+Z 照常退一步');
      return 'missing';
    }
    const prevLines = docState.lines;
    const popped = [];
    while (popped.length < offer.count) {
      const r = docState.stack.undo(docState.lines);
      if (!r) break;
      docState.lines = r.lines;
      popped.push(r.op);
    }
    // `b` is from the map the close render made: the fence line has not moved
    // (every gesture rewrote the body only), so the body starts right after it.
    const n = offer.baseSource.split('\n').length;
    const back = popped.length === offer.count &&
      docState.lines.slice(b.startLine, b.startLine + n).join('\n') === offer.baseSource;
    if (back) setDirty();
    const ok = back && await historyRerender({
      startLine: b.startLine + 1, endLine: b.startLine + n, delta: docState.lines.length - prevLines.length,
    });
    if (!ok) {
      for (let i = 0; i < popped.length; i++) docState.lines = docState.stack.redo(docState.lines).lines;
      setDirty();
      if (!back) {
        showNotice('這次的波形修改沒辦法整段退回（文件的復原紀錄跟關閉時對不上），所以沒有動；' +
          '請用 Ctrl+Z 一步一步退');
      }
      return 'refused';
    }
    pageState.waveRedoOffer = { baseDepth: offer.baseDepth, ops: popped, offer: offer };
    showWaveNotice('已退回這次的波形修改', null, null);
    return 'done';
  }

  /**
   * Ctrl+Y while the stack stands where undoWaveSession() left it: re-apply
   * the session's entries with stack.redo(), as one step, and render once. The
   * document is then exactly where the close left it, so the whole-session
   * undo is on offer again. waveRedoHolds() has checked that the top of the
   * redo branch is those very entries, so the redos cannot come up short; if
   * the render fails they are undone again.
   */
  async function redoWaveSession(ro) {
    const prevLines = docState.lines;
    let done = 0;
    while (done < ro.ops.length) {
      const r = docState.stack.redo(docState.lines);
      if (!r) break;
      docState.lines = r.lines;
      done++;
    }
    let ok = done === ro.ops.length;
    if (ok) {
      setDirty();
      const b = docState.blocks.find((x) => x.id === ro.offer.blockId);
      ok = await historyRerender(b ? { startLine: b.startLine + 1, endLine: b.startLine + 1,
        delta: docState.lines.length - prevLines.length } : undefined);
    }
    if (!ok) {
      for (let i = 0; i < done; i++) docState.lines = docState.stack.undo(docState.lines).lines;
      setDirty();
      return false;
    }
    pageState.waveUndoOffer = Object.assign({}, ro.offer, { lines: docState.lines, depth: docState.stack.depth });
    showWaveNotice('波形修改已恢復 · Ctrl+Z 整段復原', '整段復原',
      () => { revertWaveSessionFromToast(); });
    return true;
  }

  // Test-only seam, the same shape and for the same reason as
  // `__edTestGetSelection` above: the two invariants this feature has that a
  // scenario cannot otherwise see — whether the overlay is open, and whether
  // anything ever reached the seam after it closed. Nothing in the product
  // calls it.
  window.__edTestWaveState = function () {
    return {
      open: waveEditor !== null,
      stray: waveStrayGestures,
      // Task 7's two: whether the document currently believes it has
      // anything unsaved (the thing the Reload button's beforeunload guard
      // asks) and whether this session has work the file could not hold.
      // Task 11's two: whether a closed session's whole-session undo is on
      // offer and would hold now, and the same for its Ctrl+Y.
      dirty: documentIsDirty(),
      unwritten: pageState.waveUnwrittenEdit,
      undoOffer: pageState.waveUndoOffer === null ? null
        : { count: pageState.waveUndoOffer.count, blockId: pageState.waveUndoOffer.blockId, holds: waveUndoOfferValid() },
      redoOffer: pageState.waveRedoOffer === null ? null : { holds: waveRedoOfferValid() },
      seam: waveSeam === null ? null : {
        blockId: waveSeam.blockId,
        startLine: waveSeam.startLine,
        endLine: waveSeam.endLine,
        gestured: waveSeam.lastGesture !== null,
        ops: waveSeam.ops,
      },
    };
  };

  // fix 1 (F2): whether the block map still addresses the document. A failed
  // close render used to leave the two disagreeing by the session's line delta,
  // and the only way a scenario could see it was to make an ordinary edit
  // afterwards and read the corrupted file — a real assertion, but one that
  // cannot say WHICH of the two moved. Nothing in the product calls this.
  window.__edTestBlockSpan = function (id) {
    const b = docState.blocks.find((x) => x.id === id);
    return b === undefined ? null : {
      startLine: b.startLine, endLine: b.endLine, docLines: docState.lines.length,
      text: docState.lines.slice(b.startLine - 1, b.endLine).join('\n'),
    };
  };

  // The caret stays put, as at 編輯圖表; the click commits what was typed.
  waveEditBtn.addEventListener('mousedown', (e) => e.preventDefault());
  waveEditBtn.addEventListener('click', () => {
    if (waveDiagramEl === null) return;
    // The only way this rejects is a programming error — the `.content` mount
    // guard, which throws by design, or a store that threw where it promised
    // not to. Reported rather than swallowed, and NOT rethrown: an unhandled
    // rejection out of a click handler is a page-level error, and the state
    // this needs to keep consistent (`waveEditor` / `waveSeam`) is already
    // unwound above.
    openWaveEditor(waveDiagramEl).catch((err) => {
      console.error('md2doc: the wave editor could not open', err);
    });
  });

  return {
    waveEditBtn, waveEditorIsModal, isSaveGesture, waveDiagramInside, openWaveEditor,
    waveUndoOfferValid, waveRedoOfferValid, undoWaveSession, redoWaveSession,
    get waveDiagramEl() { return waveDiagramEl; },
  };
}

return { create };

});
