'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageDiagramPanel` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageDiagramPanel = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The Graphviz / Mermaid panel: the 編輯圖表 button drawn over a diagram, and the
// panel it opens in the block (the source, a live preview, its own undo).
//
// Document: blocks, lines.
// Render state: blocksCommits, reconcileEpoch, reconcilePromise.
// State read: currentBurst, switching, blockSelection.
// State written: activeEditor, diagramPanelState, discardedRawEdit, pristineInsert, codeEditReenterHold.
// Gives: diagramEditBtn, diagramEditBlock, isDiagramBlock, reconcileDiagramEditBtn,
//   liveDiagramPanel, openDiagramPanel, stepDiagramHistory, diagramPanelIsOpen,
//   scheduleDiagramPreview, openDiagramPanelFromGesture.
function create(page) {
  const {
    pageState, renderState, docState, ED, dropDiscardedBurst, switchAwayFrom, setDirty, showError, showNotice,
    showUnexpectedFailure, RENDER_SUPERSEDED, diagramEngineGaveUp, loadDiagramEngine,
    startReconcileRender, FLIGHT_DROPPED_MESSAGE, autoSize, codeEditLib,
    CODE_EDIT_TICK_MS, commitFencedRangeAndRender, codeChipIcon, discardPristineInsert, blockElAtLine,
    setBlockSelection, blockRecOf, captureBlockIdentity, DROPPED_GESTURE_MESSAGE, commitsSettled,
    settleCommits, blockReadsAsDrawn, refindBlock, toolbarTopInset, saveAfterLastSave,
    waveEditorIsModal, typeAhead,
  } = page;

  // ── v3.17.0 T4: the 編輯圖表 button on Graphviz and Mermaid blocks (E8) ──
  // A fixed singleton on document.body, never inside .content (the wave
  // button's reason), at the top-right of the diagram the pointer is over. A
  // diagram block is a fenced block whose rendered first child is the
  // graphviz or mermaid div; it has no code chips (those need a pre), so the
  // two hover paths cannot both fire on one block. The click opens the
  // diagram panel (openDiagramPanel(), T5).
  const diagramEditBtn = document.createElement('button');
  diagramEditBtn.type = 'button';
  diagramEditBtn.className = 'ed-diagram-edit-btn';
  diagramEditBtn.title = '編輯這張圖表的原始碼，並即時預覽';
  diagramEditBtn.hidden = true;
  diagramEditBtn.insertAdjacentHTML('beforeend', codeChipIcon('pencil'));
  const diagramEditLabel = document.createElement('span');
  diagramEditLabel.textContent = '編輯圖表';
  diagramEditBtn.appendChild(diagramEditLabel);
  document.body.appendChild(diagramEditBtn);
  let diagramEditBlock = null; // the .ed-block the button is drawn for

  // 'dot' | 'mermaid' | null. An allow-list on the rendered first child: a
  // dot block whose bake failed renders a pre and is an ordinary code block.
  function isDiagramBlock(blockEl) {
    if (!blockEl || typeof blockEl.getAttribute !== 'function' ||
        blockEl.getAttribute('data-block-type') !== 'code') return null;
    const first = blockEl.firstElementChild;
    if (!first || !first.classList) return null;
    if (first.classList.contains('graphviz')) return 'dot';
    if (first.classList.contains('mermaid')) return 'mermaid';
    return null;
  }


  // After a render: a block the render replaced takes its button with it.
  function reconcileDiagramEditBtn() {
    if (diagramEditBlock !== null && !diagramEditBlock.isConnected) hideDiagramEditBtn();
  }

  function hideDiagramEditBtn() {
    if (diagramEditBlock === null && diagramEditBtn.hidden) return;
    diagramEditBlock = null;
    diagramEditBtn.hidden = true;
  }

  function showDiagramEditBtnFor(blockEl) {
    if (waveEditorIsModal() || !blockEl || !blockEl.isConnected || isDiagramBlock(blockEl) === null ||
        blockEl.querySelector('.ed-raw, .ed-diagram-panel')) { hideDiagramEditBtn(); return; }
    if (diagramEditBlock === blockEl && !diagramEditBtn.hidden) return;
    const r = blockEl.firstElementChild.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) { hideDiagramEditBtn(); return; }
    diagramEditBlock = blockEl;
    diagramEditBtn.hidden = false;
    // The wave button's formula: nudged inside the diagram, never under the
    // toolbar band, never off the viewport.
    diagramEditBtn.style.top = Math.round(Math.max(toolbarTopInset() + 4, r.top + 6)) + 'px';
    diagramEditBtn.style.left = Math.round(Math.max(4,
      Math.min(r.right - diagramEditBtn.offsetWidth - 6,
               document.documentElement.clientWidth - diagramEditBtn.offsetWidth - 6))) + 'px';
  }

  document.addEventListener('mouseover', (ev) => {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function') return;
    if (t.closest('.ed-diagram-edit-btn')) return;
    // v3.40.0: the caption placeholder under a diagram is not the diagram.
    const blk = t.closest('.ed-cap-slot') ? null : t.closest('.ed-block[data-block-type="code"]');
    if (blk && isDiagramBlock(blk) !== null) showDiagramEditBtnFor(blk); else hideDiagramEditBtn();
  }, true);
  document.addEventListener('scroll', () => { hideDiagramEditBtn(); }, { passive: true, capture: true });
  window.addEventListener('resize', () => { hideDiagramEditBtn(); });
  // A press on the button never moves focus; the click opens the panel.
  diagramEditBtn.addEventListener('mousedown', (e) => { e.preventDefault(); });
  diagramEditBtn.addEventListener('click', () => {
    const blk = diagramEditBlock;
    if (!blk || !blk.isConnected) { hideDiagramEditBtn(); return; }
    hideDiagramEditBtn();
    openDiagramPanelFromGesture(blk).catch(showUnexpectedFailure);
  });

  // ── v3.17.0 T5: the diagram panel — the source and a live preview (D15) ──
  //
  // 編輯圖表 replaces the block's content in place, the raw box's way (the
  // rendered HTML is kept to put back on Esc): a header (Graphviz / Mermaid,
  // the hint, 完成), the source in a textarea, the preview, and one message
  // line under it. Inside the block, never a fixed overlay on body: the panel
  // is the block while it is open.
  //
  // It is an `activeEditor`, so switchAwayFrom(), a click elsewhere, undo /
  // redo and the flight guard resolve it as they resolve the raw box and the
  // in-place code edit. 完成, Ctrl/Cmd+Enter and focus leaving the panel
  // commit: one commitRangeEdit over the whole fenced range, the fence lines
  // and info string kept (unchanged → no op, no undo step). Esc discards. Its
  // commit keeps the eight obligations of openRawEditor()'s commit() and
  // cancelAndMaybeDiscard() (R27), through commitFencedRangeAndRender(), which
  // it shares with the code edit. Ctrl+S commits, saves and opens the panel
  // again where the caret was (R48 / R56 (c)).
  //
  // Preview (D15): 500 ms after the last input, and once on open. Graphviz
  // asks POST /api/preview (stateless: never /api/render, which records the
  // document's draw.io references); Mermaid renders in the browser through
  // md2docTheme.renderMermaid(), on the theme runtime's serial chain (D13). A
  // sequence number drops every answer but the newest request's, so a slow
  // older answer never replaces a newer one. An error, or an answer with
  // nothing to draw (an empty source, an empty svg: R56 (a)), keeps the last
  // good svg under .is-stale and says so on the message line. The preview
  // carries neither .graphviz nor .mermaid: the lightbox, adoptMermaids() and
  // the recolour observer key on those. Graphviz is recoloured here, and again
  // on a theme switch; Mermaid is drawn again in the new theme.
  const DIAGRAM_PREVIEW_MS = 500;
  const DIAGRAM_PREVIEW_FAILED = '預覽失敗（伺服器沒有回應）';
  const DIAGRAM_PREVIEW_EMPTY = '沒有可預覽的內容';
  const DIAGRAM_ERROR_PREFIX = '圖表有誤：';
  const DIAGRAM_NO_MERMAID = '預覽失敗（Mermaid 引擎沒有載入）';
  const DIAGRAM_LANG_LABEL = { dot: 'Graphviz', mermaid: 'Mermaid' };

  // The open panel, or null. A render that replaced its block, or cleared
  // `activeEditor` for it, has ended it; its timer, listeners and theme
  // subscription go with it.
  function liveDiagramPanel() {
    const s = pageState.diagramPanelState;
    if (!s) return null;
    if (pageState.activeEditor === s.editor && s.panel.isConnected) return s;
    pageState.diagramPanelState = null;
    disposeDiagramPanel(s);
    return null;
  }
  function disposeDiagramPanel(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    if (s.historyTimer) { clearTimeout(s.historyTimer); s.historyTimer = null; }
    s.previewSeq++; // an answer still out lands nowhere
    s.listeners.abort();
    if (s.offTheme) { s.offTheme(); s.offTheme = null; }
  }
  function diagramThemeIsDark() {
    const t = window.md2docTheme;
    return !!(t && typeof t.isDark === 'function' && t.isDark());
  }
  function firstLineOf(text) {
    return String(text === undefined || text === null ? '' : text).split('\n')[0].trim();
  }

  // The block's lines for `text`: the opening and closing fence lines as they
  // were, unless the text holds a run of the fence character that needs a
  // longer fence (D10's rule); an unterminated fence gets its closing line.
  function diagramFenceLines(s, text) {
    const f = s.fence;
    const body = text.split('\n');
    const built = codeEditLib.buildFence({ indent: f.indent, char: f.char, open: f.open, info: f.info, body });
    if (built[0].length - f.indent.length - f.info.length !== f.open) return built;
    const src = s.source.split('\n');
    return [src[0]].concat(body, [f.closed ? src[1 + f.body.length] : built[built.length - 1]]);
  }
  // R23: the session by value in the raw box's shape, the whole fenced block.
  function diagramPanelSnapshot(s) {
    const built = diagramFenceLines(s, s.ta.value);
    return { blockId: s.blockId, range: null, startLine: s.startLine, endLine: s.endLine, source: s.source,
      value: built.join('\n'), caret: built[0].length + 1 + s.ta.selectionStart };
  }

  // The panel's language for a block: what isDiagramBlock() reads from the
  // render, or — only for the Ctrl+S re-entry (`want`, the language of the
  // panel being reopened) — the fence's info string when the render is not
  // a diagram. A dot source with a syntax error renders as plain code (the
  // bake's fallback), and the panel must still open again on it (fix round
  // 1, I1).
  const DIAGRAM_INFO_KIND = { dot: 'dot', graphviz: 'dot', mermaid: 'mermaid' };
  function diagramPanelKindOf(blockEl, want) {
    const kind = isDiagramBlock(blockEl);
    if (kind || !want || !codeEditLib || !blockEl || blockEl.getAttribute('data-block-type') !== 'code') return kind;
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return null;
    const f = codeEditLib.parseFence(docState.lines.slice(rec.startLine - 1, rec.endLine));
    const word = f ? f.info.split(/\s+/)[0].toLowerCase() : '';
    return DIAGRAM_INFO_KIND[word] === want ? want : null;
  }

  // Opens the panel on a Graphviz or Mermaid block. false when it is not one
  // (or has no fenced source); true otherwise, including when another session
  // could not be resolved (it stays open with its banner) or the block went
  // away meanwhile (notice). `opts.seed` ({ value, selStart, selEnd,
  // previewHtml }) is the Ctrl+S re-entry: the text the old panel held, which
  // may be ahead of the file; `opts.kind` is that panel's language.
  async function openDiagramPanel(blockEl, opts) {
    const o = opts || {};
    let kind = diagramPanelKindOf(blockEl, o.kind);
    if (!kind || !codeEditLib) return false;
    // openRawEditor()'s Task G guard: every other session is resolved BEFORE
    // this one registers, so the focusout that focusing the source raises
    // finds nothing to resolve. The 編輯圖表 press keeps focus where it was,
    // so focus is taken off first: a surface that keeps focus can open its
    // burst again after the resolution (measured: the empty transient a "/"
    // insert leaves below the diagram), and its focusout on ta.focus() below
    // then resolved the brand-new, untouched panel — closed in the gesture
    // that opened it. The blur's own focusout starts that resolution now,
    // and the switchAwayFrom() below joins it.
    const ae = document.activeElement;
    // v3.43.0: that resolution may write the empty line an Enter left (a
    // blank row) and redraw this block: it is found again (refindBlock()).
    const seen = commitsSettled() && !renderState.blocksCommits ? captureBlockIdentity(blockEl) : null;
    if (ae && ae !== document.body && !blockEl.contains(ae) && typeof ae.blur === 'function') ae.blur();
    if (pageState.switching || (pageState.activeEditor && pageState.activeEditor.blockEl !== blockEl) ||
        (pageState.currentBurst && pageState.currentBurst.blockEl !== blockEl)) {
      const ok = await switchAwayFrom();
      if (!ok) return true;
      blockEl = refindBlock(blockEl, seen);
      if (!blockEl) { showError(DROPPED_GESTURE_MESSAGE, null, null); return true; }
      kind = diagramPanelKindOf(blockEl, o.kind);
      if (!kind) return false;
    }
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return false;
    const source = docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n');
    const fence = codeEditLib.parseFence(source.split('\n'));
    if (!fence) return false;
    const body = fence.body.join('\n');

    const panel = document.createElement('div');
    panel.className = 'ed-diagram-panel';
    const head = document.createElement('div');
    head.className = 'ed-diagram-head';
    const langEl = document.createElement('span');
    langEl.className = 'ed-diagram-lang';
    langEl.textContent = DIAGRAM_LANG_LABEL[kind];
    const hint = document.createElement('span');
    hint.className = 'ed-diagram-hint';
    hint.textContent = '預覽在停止輸入 0.5 秒後更新';
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'ed-diagram-done';
    done.textContent = '完成';
    head.appendChild(langEl);
    head.appendChild(hint);
    head.appendChild(done);
    const ta = document.createElement('textarea');
    ta.className = 'ed-diagram-src';
    ta.spellcheck = false;
    ta.setAttribute('aria-label', DIAGRAM_LANG_LABEL[kind] + ' 原始碼');
    ta.value = o.seed ? o.seed.value : body;
    const preview = document.createElement('div');
    preview.className = 'ed-diagram-preview';
    preview.tabIndex = -1; // R36: a press on it may take focus, inside the panel
    if (o.seed && o.seed.previewHtml) preview.insertAdjacentHTML('beforeend', o.seed.previewHtml);
    const msg = document.createElement('div');
    msg.className = 'ed-diagram-error';
    msg.hidden = true;
    msg.setAttribute('role', 'status');
    panel.appendChild(head);
    panel.appendChild(ta);
    panel.appendChild(preview);
    panel.appendChild(msg);

    const s = {
      kind, blockEl, panel, ta, preview, msg, fence, body, source,
      blockId: rec.id, startLine: rec.startLine, endLine: rec.endLine,
      originalHtml: blockEl.innerHTML, darkAtOpen: diagramThemeIsDark(),
      timer: null, previewSeq: 0, inflight: null, lastResult: undefined, reentering: null, pressInside: false,
      listeners: new AbortController(), offTheme: null, editor: null,
      history: null, historyTimer: null, composing: false,
    };
    s.editor = {
      blockEl,
      hasChanges: () => s.ta.value !== s.body,
      snapshot: () => diagramPanelSnapshot(s),
      commitNow: () => commitDiagramPanel(s),
      cancelNow: () => cancelDiagramPanel(s),
      reanchor: () => reanchorDiagramPanel(s),
      end: () => endDiagramPanelVisual(s),
    };
    pageState.activeEditor = s.editor;
    // Fix round 1 (M3): a panel a render other than its own ended (its
    // commit was superseded) is never read through liveDiagramPanel() again
    // once this one takes the slot; its theme subscription goes now.
    if (pageState.diagramPanelState && pageState.diagramPanelState !== s) disposeDiagramPanel(pageState.diagramPanelState);
    pageState.diagramPanelState = s;
    hideDiagramEditBtn();
    // Detach census: nothing in a rendered diagram holds focus (the button's
    // press keeps it where it was), so this write detaches no focused node.
    blockEl.replaceChildren(panel);
    autoSize(ta);
    ta.focus({ preventScroll: true });
    if (o.seed) ta.setSelectionRange(o.seed.selStart, o.seed.selEnd);
    else ta.setSelectionRange(0, 0);
    // v3.17.3 C7: the panel's own text history, the code edit's model. The
    // Ctrl+S re-entry hands the closing panel's history to this one (what
    // was typed before the save stays undoable); any other open starts one.
    s.history = (o.seed && o.seed.history) || new codeEditLib.TextHistory({ text: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd });
    if (o.seed && o.seed.history) pushDiagramHistory(s);

    const on = { signal: s.listeners.signal };
    ta.addEventListener('input', () => { autoSize(ta); scheduleDiagramPreview(s); scheduleDiagramHistory(s); setDirty(); }, on);
    ta.addEventListener('compositionstart', () => { s.composing = true; }, on);
    ta.addEventListener('compositionend', () => { s.composing = false; scheduleDiagramHistory(s); }, on);
    // The browser's own undo (a menu, a gesture) steps the panel's history
    // too, never the textarea's native stack (a history step sets the value
    // and empties that).
    ta.addEventListener('beforeinput', (e) => {
      if (e.inputType !== 'historyUndo' && e.inputType !== 'historyRedo') return;
      e.preventDefault();
      stepDiagramHistory(s, e.inputType === 'historyUndo' ? -1 : 1);
    }, on);
    panel.addEventListener('keydown', (e) => onDiagramPanelKeydown(s, e), on);
    // R36: a press inside never ends the panel. On anything but the source
    // and the preview it keeps focus where it is; a focusout with no
    // relatedTarget right after a press inside is that press, not a leave.
    panel.addEventListener('mousedown', (e) => {
      s.pressInside = true;
      setTimeout(() => { s.pressInside = false; }, 0);
      const t = e.target;
      if (t === ta || (t && t.closest && t.closest('.ed-diagram-preview'))) return;
      e.preventDefault();
    }, on);
    panel.addEventListener('focusout', (e) => {
      if (liveDiagramPanel() !== s) return;
      if (e.relatedTarget && panel.contains(e.relatedTarget)) return;
      if (!e.relatedTarget && s.pressInside) return;
      switchAwayFrom();
    }, on);
    done.addEventListener('click', () => {
      if (liveDiagramPanel() === s && !s.reentering) commitDiagramPanel(s).catch(showUnexpectedFailure);
    }, on);
    const theme = window.md2docTheme;
    if (theme && typeof theme.onTheme === 'function') {
      s.offTheme = theme.onTheme((dark) => {
        if (liveDiagramPanel() !== s) return;
        if (s.kind === 'dot') {
          const svg = s.preview.querySelector('svg');
          if (svg) theme.recolourSvg(svg, dark);
          return;
        }
        // Mermaid's colours are its config: drawn again in the theme now on
        // screen (renderMermaid() reads it when its turn comes).
        if (s.timer) { clearTimeout(s.timer); s.timer = null; }
        runDiagramPreview(s);
      });
    }
    if (o.seed) setDirty();
    runDiagramPreview(s);
    return true;
  }

  // Keys of the panel's own (R25: the document keydown leaves the rest of
  // them alone). Esc discards, Ctrl/Cmd+Enter commits, Ctrl/Cmd+S commits,
  // saves and reopens, Tab in the source inserts two spaces (R36). While a
  // Ctrl+S is out, Esc / Ctrl+Enter / a second Ctrl+S are kept for the panel
  // it reopens.
  function onDiagramPanelKeydown(s, e) {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    let act = null;
    if (e.key === 'Escape' && !mod && !e.altKey) act = 'cancel';
    else if (e.key === 'Enter' && mod) act = 'commit';
    else if (mod && !e.altKey && !e.shiftKey && (e.key === 's' || e.key === 'S')) act = 'save';
    else if (e.key === 'Tab' && !mod && !e.altKey && !e.shiftKey && e.target === s.ta) act = 'tab';
    else if (mod && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z')) act = 'undo';
    else if (mod && !e.altKey && ((!e.shiftKey && (e.key === 'y' || e.key === 'Y')) ||
        (e.shiftKey && (e.key === 'z' || e.key === 'Z')))) act = 'redo';
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    if (act === 'tab') {
      // One step of its own, after the typing before it.
      flushDiagramTyping(s);
      insertIntoDiagramSource(s.ta, '  ');
      flushDiagramTyping(s);
      return;
    }
    if (act === 'undo' || act === 'redo') { stepDiagramHistory(s, act === 'undo' ? -1 : 1); return; }
    if (s.reentering) { s.reentering[act] = true; return; }
    if (s.inflight || liveDiagramPanel() !== s) return; // a commit is out: it ends the panel, or leaves it open on failure
    if (act === 'cancel') cancelDiagramPanel(s).catch(showUnexpectedFailure);
    else if (act === 'commit') commitDiagramPanel(s).catch(showUnexpectedFailure);
    else commitDiagramPanelAndReenter(s, { save: true }).catch(showUnexpectedFailure);
  }
  // Through the browser's own insertText (its input event schedules the
  // preview); Ctrl+Z takes the two spaces back through the panel's history.
  function insertIntoDiagramSource(ta, text) {
    let ok = false;
    try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
    if (!ok) {
      ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
      ta.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  // v3.17.3 C1 / C7: the panel's text history, stepped by Ctrl+Z / Ctrl+Y in
  // the panel and by the toolbar's 復原 / 重做 while it is open. A step at
  // most once per idle tick of typing (CODE_EDIT_TICK_MS, the code edit's),
  // never inside an IME composition. A step changes the panel's text only:
  // the file is reached when the panel commits, as one document step.
  function pushDiagramHistory(s) {
    const ta = s.ta;
    s.history.push({ text: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd });
  }
  function scheduleDiagramHistory(s) {
    if (s.historyTimer) clearTimeout(s.historyTimer);
    s.historyTimer = setTimeout(() => {
      s.historyTimer = null;
      if (liveDiagramPanel() !== s || s.composing) return;
      pushDiagramHistory(s);
    }, CODE_EDIT_TICK_MS);
  }
  function flushDiagramTyping(s) {
    if (s.historyTimer) { clearTimeout(s.historyTimer); s.historyTimer = null; }
    if (!s.composing) pushDiagramHistory(s);
  }
  function stepDiagramHistory(s, dir) {
    flushDiagramTyping(s);
    const snap = dir < 0 ? s.history.undo() : s.history.redo();
    if (!snap) return; // nothing left: the document stack is never reached from here
    const ta = s.ta;
    ta.value = snap.text;
    if (document.activeElement === ta) ta.setSelectionRange(snap.selStart, snap.selEnd);
    autoSize(ta);
    scheduleDiagramPreview(s);
    setDirty(); // R47: the dot and the status follow the panel's text
  }
  // Whether the panel is open right now, with no side effect (unlike
  // liveDiagramPanel(), which disposes a panel a render took away).
  function diagramPanelIsOpen() {
    const s = pageState.diagramPanelState;
    return !!s && pageState.activeEditor === s.editor && s.panel.isConnected;
  }

  function scheduleDiagramPreview(s) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => { s.timer = null; runDiagramPreview(s); }, DIAGRAM_PREVIEW_MS);
  }
  async function runDiagramPreview(s) {
    if (liveDiagramPanel() !== s) return;
    const seq = ++s.previewSeq;
    const src = s.ta.value;
    let out;
    if (!src.trim()) out = { svg: '' };
    else {
      try {
        out = s.kind === 'dot' ? await fetchDotPreview(src) : await renderMermaidPreview(src);
      } catch (e) {
        out = { error: DIAGRAM_PREVIEW_FAILED };
      }
    }
    // Newest request wins: an answer to an older one is dropped.
    if (seq !== s.previewSeq || liveDiagramPanel() !== s) return;
    showDiagramPreview(s, out);
  }
  // R31: 200 { svg } is a drawing (an empty one is nothing to show), 422 is
  // the engine's first line, anything else the generic line.
  async function fetchDotPreview(src) {
    let res;
    try {
      res = await fetch('/api/preview', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fileId: ED.fileId, lang: 'dot', source: src }),
      });
    } catch (e) {
      return { error: DIAGRAM_PREVIEW_FAILED };
    }
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (res.status === 200 && j && typeof j.svg === 'string') return { svg: j.svg };
    if (res.status === 422 && j && firstLineOf(j.error)) return { error: firstLineOf(j.error), engine: true };
    return { error: DIAGRAM_PREVIEW_FAILED };
  }
  async function renderMermaidPreview(src) {
    if (typeof window.mermaid === 'undefined') {
      if (diagramEngineGaveUp['mermaid.js']) return { error: DIAGRAM_NO_MERMAID };
      try { await loadDiagramEngine('mermaid.js'); } catch (e) { return { error: DIAGRAM_NO_MERMAID }; }
    }
    const theme = window.md2docTheme;
    if (!theme || typeof theme.renderMermaid !== 'function') return { error: DIAGRAM_NO_MERMAID };
    try {
      return { svg: await theme.renderMermaid(src) };
    } catch (e) {
      const line = firstLineOf(e && e.message !== undefined ? e.message : e);
      return line ? { error: line, engine: true } : { error: DIAGRAM_PREVIEW_FAILED };
    }
  }
  function setDiagramMessage(s, kind, text) {
    if (!kind) {
      s.msg.hidden = true;
      s.msg.textContent = '';
      s.msg.removeAttribute('data-kind');
      s.ta.removeAttribute('aria-invalid');
      return;
    }
    s.msg.hidden = false;
    s.msg.setAttribute('data-kind', kind);
    s.msg.textContent = text;
    // v3.38.1: the error line is red, the "nothing to preview" line muted; the
    // source box says which to a screen reader or an AI agent (nothing drawn).
    if (kind === 'error') s.ta.setAttribute('aria-invalid', 'true');
    else s.ta.removeAttribute('aria-invalid');
  }
  function showDiagramPreview(s, out) {
    const pv = s.preview;
    if (out.svg) {
      // Detach census (d): the preview's own children; the preview itself
      // (which can hold focus, R36) stays in the document.
      pv.innerHTML = out.svg;
      pv.classList.remove('is-stale');
      setDiagramMessage(s, null);
      const svg = pv.querySelector('svg');
      const theme = window.md2docTheme;
      if (svg && theme && diagramThemeIsDark()) {
        // A Mermaid render in the dark config is a live one (drawDark()'s
        // mark): only its author-styled shapes and labels are recoloured.
        if (s.kind === 'mermaid') svg.setAttribute('data-md2doc-live', '');
        theme.recolourSvg(svg, true);
      }
      return;
    }
    if (pv.querySelector('svg')) pv.classList.add('is-stale');
    // v3.39.0: the engine's own line is prefixed, as the formula editor's is
    // (「LaTeX 有誤：」), so it reads as an error without its red; md2doc's own
    // 預覽失敗（…） lines already say what happened.
    if (out.error) setDiagramMessage(s, 'error', out.engine ? DIAGRAM_ERROR_PREFIX + out.error : out.error);
    else setDiagramMessage(s, 'empty', DIAGRAM_PREVIEW_EMPTY);
  }

  function runDiagramPanelCommit(s) {
    if (!s.inflight) {
      s.inflight = commitDiagramPanelBody(s).then((r) => { s.lastResult = r; return r; })
        .finally(() => { s.inflight = null; });
    }
    return s.inflight;
  }
  async function commitDiagramPanel(s) {
    return (await runDiagramPanelCommit(s)) !== false;
  }
  // true, false (the render failed: rolled back, the panel stays open on its
  // text, the banner is up) or RENDER_SUPERSEDED.
  async function commitDiagramPanelBody(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    const text = s.ta.value;
    // Unchanged first, like the code edit (R49 M1): leaving an untouched
    // panel writes nothing and never starts a reconciliation.
    if (text === s.body) return await cancelDiagramPanel(s);
    if (renderState.blocksCommits) {
      if (!renderState.reconcilePromise) startReconcileRender();
      return false;
    }
    const r = await commitFencedRangeAndRender(s.startLine, s.endLine, diagramFenceLines(s, text).join('\n'));
    if (r === null) return await cancelDiagramPanel(s);
    if (r === false || r === RENDER_SUPERSEDED) return r;
    endDiagramPanelVisual(s);
    return true;
  }
  // Esc and the cancel path: nothing written. An untouched pristine insert
  // goes away again, as the raw box's cancelAndMaybeDiscard() does.
  //
  // Final review I2: what Esc throws away is parked in `discardedRawEdit`,
  // as the raw box's Esc parks its text, so the next Ctrl+Z reopens the block
  // with it (a raw box over the whole fenced block: the snapshot is in that
  // shape, R23). Measured before: type in the panel, Esc, Ctrl+Z, and the
  // typing was gone for good. Not for a pristine insert (the block itself
  // goes) or a panel with nothing typed.
  async function cancelDiagramPanel(s) {
    const wasPristine = !!(pageState.pristineInsert && pageState.pristineInsert.blockId === s.blockId);
    if (wasPristine) pageState.pristineInsert = null;
    if (!wasPristine && s.ta.value !== s.body) {
      dropDiscardedBurst();
      // v3.17.2 B3 (R75): plus what the panel needs to open again on it
      // (restoreDiscardedRawEdit()); the raw-box shape stays the fallback.
      pageState.discardedRawEdit = Object.assign(diagramPanelSnapshot(s), { diagram: {
        kind: s.kind, value: s.ta.value, selStart: s.ta.selectionStart, selEnd: s.ta.selectionEnd,
        previewHtml: s.preview.innerHTML,
      } });
    }
    endDiagramPanelVisual(s);
    if (wasPristine) return await discardPristineInsert();
    return true;
  }
  // openRawEditor()'s reanchor(), for a panel a patch render kept on screen;
  // otherwise the panel ends on screen as well (R27 (7)).
  function reanchorDiagramPanel(s) {
    const raw = s.blockEl.getAttribute('data-block-id');
    const b = raw === null ? null : docState.blocks.find((x) => x.id === Number(raw));
    if (b && b.endLine >= b.startLine && docState.lines.slice(b.startLine - 1, b.endLine).join('\n') === s.source) {
      s.blockId = b.id;
      s.startLine = b.startLine;
      s.endLine = b.endLine;
      return true;
    }
    endDiagramPanelVisual(s);
    return false;
  }
  // Ends the panel on screen. `activeEditor` is cleared FIRST (R36, R27 (5)):
  // putting the rendered HTML back detaches the focused source, and the
  // focusout that raises must find no session to resolve. A block still on
  // screen gets the HTML it had at the open back, drawn for the theme on
  // screen now.
  function endDiagramPanelVisual(s) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (pageState.diagramPanelState === s) pageState.diagramPanelState = null;
    disposeDiagramPanel(s);
    if (s.panel.isConnected) {
      s.blockEl.innerHTML = s.originalHtml;
      redrawRestoredDiagram(s);
    }
    setDirty(); // R47: a panel left unchanged reads clean again
  }
  // The restored HTML is a copy: a Mermaid host is a new node the theme
  // runtime does not know (adopted and drawn again in the theme on screen),
  // and a Graphviz svg holds the colours of the theme it was opened in.
  function redrawRestoredDiagram(s) {
    if (s.kind === 'mermaid') {
      if (typeof window.__md2docThemeMermaid === 'function') {
        try { window.__md2docThemeMermaid(); } catch (e) { /* the block keeps the markup it had */ }
      }
      return;
    }
    const theme = window.md2docTheme;
    const svg = s.blockEl.querySelector('.graphviz svg');
    if (svg && theme && diagramThemeIsDark() !== s.darkAtOpen) theme.recolourSvg(svg, diagramThemeIsDark());
  }

  // R48 / R56 (c): commit through switchAwayFrom() (the gate a click
  // elsewhere uses), open the panel again on the block at the same start line
  // with the text and selection the old one held — what was typed into it
  // while the render was out included — then save. Keys that landed elsewhere
  // meanwhile (focus on BODY once the render took the old panel away) are
  // held by the code edit's hold and replayed into the new one. A failed
  // render leaves the panel open (R27 (3)); a superseded one leaves no block
  // to open on, and the held keys are dropped with the notice.
  async function commitDiagramPanelAndReenter(s, opts) {
    const ta = s.ta;
    const startLine = s.startLine;
    const sent = ta.value; // what this commit writes
    flushDiagramTyping(s); // v3.17.3 C7: the typing before the save is a step of the history carried on
    const flags = { cancel: false, commit: false, save: false };
    s.reentering = flags;
    const hold = { keys: [], clickedAway: false, passTarget: ta, panel: s };
    pageState.codeEditReenterHold = hold;
    let ok;
    try {
      ok = await switchAwayFrom();
    } finally {
      // v3.17.16 I2: a claimed hold is the claiming gesture's to release.
      if (pageState.codeEditReenterHold === hold && !hold.claimed) pageState.codeEditReenterHold = null;
      s.reentering = null;
    }
    // v3.17.16 I2 (v3.17.15 R1's rule for the panel): a press that starts a
    // paragraph or a block (below the last block, the toolbar's 在上方／在下方插入,
    // 分隔線, 表格) claimed the hold.
    // The panel does not open again, and what it took after its commit (typed
    // into the old source) and the keys held before the claim go with the
    // notice; the keys from the claim on are the gesture's. Measured before:
    // W went into the reopened panel's source and was committed there
    // (`digraph { a -> cW }`).
    const keys = hold.claimed ? hold.keys.slice(0, hold.claimed.at) : hold.keys;
    // v3.17.0 T9b (T5 M6): the code edit's rules. A press that put the caret
    // in another text surface meanwhile ends the re-entry (nothing reopens or
    // takes focus back); a second Ctrl+S held here goes after this one's save.
    const savesHeld = flags.save || keys.some((k) => k.kind === 'save');
    let target = liveDiagramPanel() === s ? s : null;
    if (!target && ok && !hold.clickedAway && !hold.claimed && s.lastResult !== RENDER_SUPERSEDED) {
      const el = blockElAtLine(startLine);
      const seed = { value: ta.value, selStart: ta.selectionStart, selEnd: ta.selectionEnd,
        previewHtml: s.preview.innerHTML, history: s.history };
      if (el && diagramPanelKindOf(el, s.kind) && await openDiagramPanel(el, { seed, kind: s.kind })) target = liveDiagramPanel();
    }
    // I2: for the claiming gesture, the block the panel's commit left at its
    // start line (the toolbar's insert anchors on it, claimedAnchor()).
    if (hold.claimed) {
      const el = ok && s.lastResult !== RENDER_SUPERSEDED ? blockElAtLine(startLine) : null;
      hold.landed = el && diagramPanelKindOf(el, s.kind) ? el : null;
    }
    if (ok && opts.save) saveAfterLastSave();
    if (!target || hold.clickedAway || hold.claimed) {
      // Nowhere to reopen (a superseded render, a block gone, a press
      // elsewhere): what was typed after the commit took its text, into the
      // old source or elsewhere, is dropped — said, never silent (fix round
      // 1, I1). A panel still open (its render failed) keeps its own text.
      if (keys.some((k) => k.kind !== 'save') || (!target && ta.value !== sent)) showNotice(FLIGHT_DROPPED_MESSAGE);
      if (ok && savesHeld) saveAfterLastSave();
      return !!ok;
    }
    const leave = replayIntoDiagramPanel(target, keys);
    let end = null;
    if (flags.cancel || leave === 'cancel') end = cancelDiagramPanel(target);
    else if (flags.commit || leave === 'commit') end = commitDiagramPanel(target);
    if (end) {
      if (savesHeld) end.then((landed) => { if (landed) saveAfterLastSave(); }, () => {});
      return end;
    }
    if (savesHeld) return commitDiagramPanelAndReenter(target, { save: true });
    return !!ok;
  }
  // Text, Enter, Tab and Backspace held while the old panel was gone go into
  // the new one's source, in order; Esc (discard) or Ctrl+Enter (commit)
  // leaves after them; a held Ctrl+S is the caller's (`savesHeld`); anything
  // else is dropped with the notice.
  function replayIntoDiagramPanel(s, keys) {
    const ta = s.ta;
    let changed = false;
    let dropped = false;
    let leave = null;
    for (const k of keys) {
      if (k.kind === 'save') continue;
      if (leave) { dropped = true; continue; }
      if (k.kind === 'leave') { leave = k.esc ? 'cancel' : 'commit'; continue; }
      const text = k.kind === 'insert' ? k.data : k.kind === 'enter' ? '\n' : k.kind === 'tab' ? '  ' : null;
      if (text !== null) {
        ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
        changed = true;
      } else if (k.kind === 'backspace') {
        const a = ta.selectionStart;
        const b = ta.selectionEnd;
        ta.setRangeText('', a === b ? Math.max(0, a - 1) : a, b, 'end');
        changed = true;
      } else {
        dropped = true;
      }
    }
    if (changed) { autoSize(ta); scheduleDiagramPreview(s); flushDiagramTyping(s); setDirty(); }
    if (dropped) showNotice(FLIGHT_DROPPED_MESSAGE);
    return leave;
  }

  // v3.17.0 T5: a press on the theme toggle never takes focus from an edit,
  // so switching the theme does not end it (the click router ignores the
  // toggle's click as well).
  document.addEventListener('mousedown', (e) => {
    if (e.button === 0 && e.target && e.target.closest && e.target.closest('.md2doc-theme-toggle')) e.preventDefault();
  }, true);

  // The button's gesture: whatever else is open (a paragraph typed in a
  // moment ago) is resolved first, and its render may replace this block. It
  // is found again by content, only when it is the one block with that source
  // (R104, as the click router does), else the gesture is dropped with the
  // notice.
  // `opts.reselect` (Enter on a selected block, R60 (3)): when the panel does
  // not open after all (openDiagramPanel() false: the block is no Graphviz /
  // Mermaid block with a fenced source by then), the block is selected again.
  function openDiagramPanelFromGesture(blk, opts) { return typeAhead(() => openPanelFromGesture(blk, opts)); }
  async function openPanelFromGesture(blk, opts) {
    const epochAtPress = renderState.reconcileEpoch;
    const identity = commitsSettled() && !renderState.blocksCommits ? captureBlockIdentity(blk) : null;
    if (!(await switchAwayFrom())) return;
    await settleCommits();
    const live = refindBlock(blk, identity);
    if (!live || renderState.reconcileEpoch !== epochAtPress || (renderState.blocksCommits && !blockReadsAsDrawn(live))) {
      showError(DROPPED_GESTURE_MESSAGE, null, null);
      return;
    }
    const opened = await openDiagramPanel(live);
    if (opened === false && opts && opts.reselect && live.isConnected && !pageState.blockSelection && !pageState.activeEditor) {
      const rec = blockRecOf(live);
      if (rec) setBlockSelection({ anchorLine: rec.startLine, focusLine: rec.startLine });
    }
  }

  return {
    diagramEditBtn, isDiagramBlock, reconcileDiagramEditBtn, liveDiagramPanel, openDiagramPanel,
    stepDiagramHistory, diagramPanelIsOpen, scheduleDiagramPreview, openDiagramPanelFromGesture,
    get diagramEditBlock() { return diagramEditBlock; },
  };
}

return { create };

});
