'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCodeEditSession` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCodeEditSession = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A click on a fenced code block opens this edit on the block's own <pre>; the notes below say
// what it keeps, which keys it has and how it ends. One edit at a time: `codeEditState` in client.js.
//
// Render state: blocksCommits, reconcilePromise.
// State read: currentBurst, switching.
// State written: activeEditor, codeEditState, pristineInsert.
// Document: lines, stack.
// Flight state: holds, logLength, mapped, waitAt, waited.
// Gives: isFencedCodeBlock, codePressAt, liveCodeEdit, codeEditText, codeEditSel, placeCodeEditSelection, setCodeEditText,
//   pushCodeEditHistory, codeEditEditResult, stepCodeEditHistory, leaveCodeEdit, editCodeInPlace,
//   codeEditSnapshot, pressedOpen.

function codeEditEscape(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// v3.17.3 C2: a click lands in the RENDERED text, where the fence's indent
// is already stripped from every line; the edit's text is the body with the
// indent still on each line. Add the stripped width of every line up to the
// click's line back. Lines that do not pair up (never today) leave the
// offset as measured.
function codeEditBodyOffset(rendered, bodyLines, off) {
  const rl = String(rendered).split('\n');
  if (rl.length !== bodyLines.length) return off;
  let line = 0;
  let left = off;
  while (line < rl.length - 1 && left > rl[line].length) { left -= rl[line].length + 1; line++; }
  let add = 0;
  for (let i = 0; i <= line; i++) add += Math.max(0, bodyLines[i].length - rl[i].length);
  return off + add;
}

function create(page) {
  const {
    pageState, renderState, docState, switchAwayFrom, setDirty, showError, showUnexpectedFailure,
    RENDER_SUPERSEDED, diagramEngineGaveUp, loadDiagramEngine, startReconcileRender,
    offsetInSurface, restoreSelection, DROPPED_GESTURE_MESSAGE, codeEditLib,
    CODE_EDIT_TICK_MS, commitFencedRangeAndRender, commitCodeEditAndReenter, hideCodeChips,
    showCodeChipsUnderPointer, showCodeChipsFor, codeBlockRange, isQuoteCodeIsland, quotePrefixed,
    discardPristineInsert, handCaretOnBelow, blockRecOf, captureBlockIdentity, commitsSettled,
    refindBlock, undo, redo, typeAhead, flightState,
  } = page;

  // ── v3.17.0 T2: a fenced code block edits in place (D1–D5, D10) ────────
  //
  // A click on a fenced code block, the "/" / ＋ / toolbar 程式碼 insert, the
  // ``` shortcut and 轉換成 程式碼 open this instead of the raw box (R21,
  // R28). The block's own <pre> becomes the editing host (contenteditable and
  // data-ed-code-edit on the pre, R26) and shows the body only: no fence on
  // screen. ⠿ MD 原始碼 and Enter on a selected block still open the whole
  // block, fences included, in the raw box.
  //
  // It is an `activeEditor` like the raw box, so switchAwayFrom(), Ctrl+S, a
  // click elsewhere and the flight guard resolve it the same way. Its commit
  // keeps the eight obligations of openRawEditor()'s commit() and
  // cancelAndMaybeDiscard() in client.js (R27), written out again here because those
  // close over the textarea: the R84 reconcile guard first; an unchanged text
  // and language is the cancel path (no op, no undo step); a failed render
  // rolls back and leaves the edit open on its text; a superseded render is
  // not success yet; `activeEditor` is cleared before any write that detaches
  // the focused host; a node the patch kept loses its editing attributes;
  // reanchor() false ends the visual edit too; and an untouched pristine
  // insert is discarded on the cancel path.
  //
  // Keys (D3): Enter = a newline plus the line's indent, Tab / Shift+Tab
  // indent or dedent by two spaces, Esc and Ctrl/Cmd+Enter commit and leave,
  // Ctrl/Cmd+Z and Ctrl/Cmd+Y (Ctrl+Shift+Z) step the edit's own TextHistory
  // (D4): native undo is useless here, a re-colour replaces the host's
  // children. Undo with nothing left does nothing; it never reaches the
  // document stack while the edit is open. Ctrl+S commits, saves and opens
  // the edit again at the same caret (R48, commitCodeEditAndReenter()).

  // D1: a block of type code whose rendered first child is a <pre> (Mermaid,
  // Graphviz, math and WaveDrom render something else) and whose first
  // source line opens a fence (indented code has none).
  function isFencedCodeBlock(blockEl) {
    if (!codeEditLib || !blockEl || !blockEl.getAttribute) return false;
    // v3.32.0: a fenced code block inside a quote (prepareQuoteBody()), or a list item (data-held).
    if (isQuoteCodeIsland(blockEl) || blockEl.hasAttribute('data-held')) {
      const r = codeBlockRange(blockEl);
      const pre = blockEl.firstElementChild;
      return !!r && !!pre && pre.nodeName === 'PRE' && codeEditLib.parseFence(r.src) !== null;
    }
    if (blockEl.getAttribute('data-block-type') !== 'code') return false;
    const first = blockEl.firstElementChild;
    if (!first || first.nodeName !== 'PRE') return false;
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return false;
    return codeEditLib.parseFence(docState.lines.slice(rec.startLine - 1, rec.endLine)) !== null;
  }

  // The open edit, or null. A render that replaced the host, or cleared
  // `activeEditor` for it, has ended it; its timer and listeners go with it.
  function liveCodeEdit() {
    const s = pageState.codeEditState;
    if (!s) return null;
    if (pageState.activeEditor === s.editor && s.host.isConnected) return s;
    pageState.codeEditState = null;
    disposeCodeEdit(s);
    return null;
  }
  function disposeCodeEdit(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    s.listeners.abort();
  }

  function codeEditText(s) { return s.host.textContent; }
  // [start, end] of the selection as character offsets in the host, or null
  // when the selection is not inside it.
  function codeEditSel(s) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const r = sel.getRangeAt(0);
    if (!s.host.contains(r.startContainer) || !s.host.contains(r.endContainer)) return null;
    return [offsetInSurface(s.host, r.startContainer, r.startOffset),
      offsetInSurface(s.host, r.endContainer, r.endOffset)];
  }

  // The host's children for `text`: one <code>, rebuilt every time (so a
  // Select All + Delete that took it out gets it back), coloured when the
  // browser highlighter is loaded and knows the language (D5), plain
  // otherwise. A trailing newline gets a <br> after it, inside the <code>:
  // a final newline draws no empty line, and both engines then put what is
  // typed after it BEFORE it (measured; a <br> outside the <code>, which is
  // display: block while editing, does not help). The <br> is not text —
  // textContent and the offset helpers skip it.
  function codeEditHostHtml(text, info) {
    const hl = window.md2docHljs;
    let coloured = null;
    if (hl && typeof hl.highlightCode === 'function') {
      try { coloured = hl.highlightCode(text, info); } catch (e) { coloured = null; }
    }
    return '<code class="language-' + codeEditEscape(info) + (coloured !== null ? ' hljs' : '') + '">' +
      (coloured !== null ? coloured : codeEditEscape(text)) +
      (text.charAt(text.length - 1) === '\n' ? '<br data-ed-code-tail="">' : '') + '</code>';
  }
  // The one write of the host's children. The host is the focused element
  // itself and stays in the document, so the write detaches no focused node
  // (detach census (d); measured: no focus event across a re-colour).
  function writeCodeEditHost(s, text) {
    s.host.innerHTML = codeEditHostHtml(text, s.lang);
    s.shown = text;
  }
  function placeCodeEditSelection(s, a, f) {
    const walker = document.createTreeWalker(s.host, NodeFilter.SHOW_TEXT);
    if (!walker.nextNode()) {
      // An empty body: the caret goes inside the <code>, so what is typed
      // lands in it.
      const code = s.host.querySelector('code') || s.host;
      window.getSelection().setBaseAndExtent(code, 0, code, 0);
      return;
    }
    restoreSelection(s.host, a, f === undefined ? a : f);
  }
  function setCodeEditText(s, text, a, f) {
    writeCodeEditHost(s, text);
    if (document.activeElement === s.host) placeCodeEditSelection(s, a, f);
    setDirty(); // R47: the dot and the status follow the edit's own text
  }
  // D5: re-colour what is there now, the selection put back by offset.
  function recolourCodeEdit(s) {
    const text = codeEditText(s);
    const sel = codeEditSel(s);
    writeCodeEditHost(s, text);
    if (sel && document.activeElement === s.host) placeCodeEditSelection(s, sel[0], sel[1]);
  }

  // D4: a history step at most once per idle tick of typing, and the
  // re-colour with it — never inside an IME composition (compositionend
  // starts the tick again).
  function scheduleCodeEditTick(s) {
    if (s.timer) clearTimeout(s.timer);
    s.timer = setTimeout(() => {
      s.timer = null;
      if (liveCodeEdit() !== s || s.composing) return;
      pushCodeEditHistory(s);
      recolourCodeEdit(s);
    }, CODE_EDIT_TICK_MS);
  }
  function pushCodeEditHistory(s) {
    const text = codeEditText(s);
    const sel = codeEditSel(s) || [text.length, text.length];
    s.history.push({ text, selStart: sel[0], selEnd: sel[1] });
  }
  // The typing since the last tick becomes its own step before an action
  // that makes one of its own (Enter, Tab, paste, undo, a commit).
  function flushCodeEditTyping(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    if (!s.composing) pushCodeEditHistory(s);
  }

  // The text and selection one edit gives: 'enter' (D3: newline + indent),
  // 'tab' / 'dedent', 'insert' (`data`), 'backspace'.
  function codeEditEditResult(s, kind, data) {
    const text = codeEditText(s);
    const sel = codeEditSel(s) || [text.length, text.length];
    if (kind === 'enter') {
      const n = codeEditLib.newlineWithIndent(text.slice(0, sel[0]) + text.slice(sel[1]), sel[0]);
      return { text: n.text, selStart: n.caret, selEnd: n.caret };
    }
    if (kind === 'insert') {
      const at = sel[0] + data.length;
      return { text: text.slice(0, sel[0]) + data + text.slice(sel[1]), selStart: at, selEnd: at };
    }
    if (kind === 'backspace') {
      const from = sel[0] === sel[1] ? Math.max(0, sel[0] - 1) : sel[0];
      return { text: text.slice(0, from) + text.slice(sel[1]), selStart: from, selEnd: from };
    }
    if (kind === 'tab' && sel[0] === sel[1]) {
      return { text: text.slice(0, sel[0]) + '  ' + text.slice(sel[0]), selStart: sel[0] + 2, selEnd: sel[0] + 2 };
    }
    return codeEditLib.indentLines(text, sel[0], sel[1], kind === 'dedent');
  }
  function codeEditKeyEdit(s, kind, data) {
    flushCodeEditTyping(s);
    const r = codeEditEditResult(s, kind, data);
    setCodeEditText(s, r.text, r.selStart, r.selEnd);
    s.history.push({ text: r.text, selStart: r.selStart, selEnd: r.selEnd });
  }
  function stepCodeEditHistory(s, dir) {
    flushCodeEditTyping(s);
    const snap = dir < 0 ? s.history.undo() : s.history.redo();
    if (!snap) { if (s.born) stepPastCodeEdit(s, dir); return; } // a click opened it: the document is never reached from here
    setCodeEditText(s, snap.text, snap.selStart, snap.selEnd);
  }
  // The same history goes on into the document when the gesture that made the
  // block opened the edit (``` , 轉換成 程式碼, "/" 程式碼, a paste, an undo's
  // landing): `s.born.op` is that gesture's op. What was saved from the edit
  // since is taken back with it, as its text already was, key by key.
  async function stepPastCodeEdit(s, dir) {
    if (dir < 0 ? !docState.stack.top() : s.editor.hasChanges() || !docState.stack.redoTail().length) return;
    if (pageState.pristineInsert && pageState.pristineInsert.blockId === s.blockId) pageState.pristineInsert = null;
    endCodeEditVisual(s);
    if (dir > 0) { await redo(true); return; }
    for (let op = docState.stack.top(); op; op = op === s.born.op || docState.stack.top() === op ? null : docState.stack.top()) await undo(true);
  }

  function onCodeEditKeydown(s, e) {
    if (e.isComposing || e.keyCode === 229) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key;
    let act = null;
    if (key === 'Escape' || (key === 'Enter' && mod)) act = 'leave';
    else if (mod && !e.altKey && !e.shiftKey && (key === 's' || key === 'S')) act = 'save';
    else if (key === 'Enter' && !e.altKey) act = 'enter';
    else if (key === 'Tab' && !mod && !e.altKey) act = e.shiftKey ? 'dedent' : 'tab';
    else if (mod && !e.altKey && !e.shiftKey && (key === 'z' || key === 'Z')) act = 'undo';
    else if (mod && !e.altKey && ((!e.shiftKey && (key === 'y' || key === 'Y')) ||
        (e.shiftKey && (key === 'z' || key === 'Z')))) act = 'redo';
    if (!act) return;
    e.preventDefault();
    e.stopPropagation();
    if (act === 'leave') typeAhead(() => leaveCodeEdit(s), true); // what is typed next goes in below
    else if (act === 'save') commitCodeEditAndReenter(s, { save: true }).catch(showUnexpectedFailure);
    else if (act === 'undo' || act === 'redo') stepCodeEditHistory(s, act === 'undo' ? -1 : 1);
    else codeEditKeyEdit(s, act);
  }
  // v3.17.0 T9a (M-f): every leave (Esc, Ctrl/Cmd+Enter, unchanged or not)
  // hands the caret on once it lands, as the raw box's does. T9b: resolves
  // to whether the leave landed (a held Ctrl+S after it saves then).
  function leaveCodeEdit(s) {
    const tail = docState.lines.length - s.endLine;
    return commitCodeEdit(s).then((ok) => { if (ok) handCaretOnBelow(tail, s.blockEl); return ok; })
      .catch((e) => { showUnexpectedFailure(e); return false; });
  }
  // Plain text only, in both contenteditable modes; a paste is one step.
  function onCodeEditPaste(s, e) {
    e.preventDefault();
    e.stopPropagation();
    const dt = e.clipboardData || window.clipboardData;
    const text = dt ? dt.getData('text/plain') : '';
    if (text) codeEditKeyEdit(s, 'insert', text.replace(/\r\n?/g, '\n'));
  }
  // D1's 'true' fallback lets markup in where plaintext-only would not: no
  // formatting command (in either mode), and a dropped text arrives as plain
  // text at the drop point. A line break from anywhere but the Enter key (a soft keyboard)
  // is the Enter edit. A dropped FILE is the document's drop handler's, which
  // inserts it below the block as it did before (R43).
  function onCodeEditBeforeInput(s, e) {
    const t = e.inputType || '';
    if (/^format/.test(t)) { e.preventDefault(); return; }
    // The browser's own undo (a menu, a gesture) steps the edit's history
    // too, never the native stack a re-colour has emptied.
    if (t === 'historyUndo' || t === 'historyRedo') {
      e.preventDefault();
      stepCodeEditHistory(s, t === 'historyUndo' ? -1 : 1);
      return;
    }
    if (t === 'insertParagraph' || t === 'insertLineBreak') {
      e.preventDefault();
      codeEditKeyEdit(s, 'enter');
      return;
    }
    if (s.plainOnly || t !== 'insertFromDrop') return;
    e.preventDefault();
    const text = e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
    const ranges = typeof e.getTargetRanges === 'function' ? e.getTargetRanges() : [];
    if (ranges.length) {
      window.getSelection().setBaseAndExtent(ranges[0].startContainer, ranges[0].startOffset,
        ranges[0].endContainer, ranges[0].endOffset);
    }
    if (text) codeEditKeyEdit(s, 'insert', text.replace(/\r\n?/g, '\n'));
  }

  // R41: the caret under a click point, as an offset in the host's text, or
  // null when the point is not over it.
  function codeCaretFromPoint(host, x, y) {
    let node = null;
    let off = 0;
    if (typeof document.caretPositionFromPoint === 'function') {
      const p = document.caretPositionFromPoint(x, y);
      if (p) { node = p.offsetNode; off = p.offset; }
    } else if (typeof document.caretRangeFromPoint === 'function') {
      const r = document.caretRangeFromPoint(x, y);
      if (r) { node = r.startContainer; off = r.startOffset; }
    }
    if (!node || !host.contains(node)) return null;
    return offsetInSurface(host, node, off);
  }

  // The place a press on a code block means, read while the pressed drawing is
  // on screen: { text, offset }. It holds in a later drawing of the same text,
  // where the point itself can be over something else.
  function codePressAt(blockEl, x, y) {
    const host = blockEl.firstElementChild;
    const offset = codeCaretFromPoint(host, x, y);
    if (offset === null) return null;
    if (!flightState.holds) { tracked.forEach((t) => flightState.waited(t)); tracked = []; return { text: host.textContent, offset }; }
    // What was typed in this block before the press may still be written: the place moves with it.
    const tag = { surface: host, blockId: blockEl.getAttribute('data-block-id'), anchor: offset, focus: offset, logAt: flightState.logLength(host) };
    flightState.waitAt(tag);
    tracked.push(tag);
    return { text: host.textContent, offset, tag };
  }
  let tracked = []; // the places of presses made while something was held
  // Where `pressed` is in the body `lines`, drawn as `text`. null: another text by now.
  function pressedOffset(pressed, text, lines) {
    if (!pressed || (pressed.text !== text && !pressed.tag)) return null;
    const moved = pressed.tag ? flightState.mapped(pressed.tag, pressed.tag.anchor) - pressed.offset : 0;
    return (pressed.text === text ? codeEditBodyOffset(text, lines, pressed.offset) : pressed.offset) + moved;
  }

  // D5 / R41: the browser highlighter loads on the first edit, never
  // awaited (the caret and focus are already placed); a load that failed is
  // not asked for again, and the text stays plain.
  function ensureCodeHighlighter(s) {
    if (window.md2docHljs || diagramEngineGaveUp['highlight.js']) return;
    loadDiagramEngine('highlight.js').then(() => {
      if (liveCodeEdit() === s && !s.composing) recolourCodeEdit(s);
    }, () => {});
  }

  // A block with its editor open, pressed again before that was on screen.
  function pressedOpen(blockEl, pressed) {
    if (isFencedCodeBlock(blockEl)) return editCodeInPlace(blockEl, { pressed });
    const field = blockEl.querySelector('textarea');
    return field ? field.focus() : undefined;
  }

  // Opens the edit on `blockEl` with the caret at `opts.offset` (default 0)
  // or under the click point `opts.clientX/clientY` (`opts.pressed`: codePressAt()
  // of an earlier drawing). false when the block is
  // not a fenced code block (the caller opens the raw box instead); true
  // otherwise, including when another session could not be resolved (it
  // stays open with its banner) or the block went away meanwhile (notice).
  // Nothing is awaited on the common path, so focus and caret are placed in
  // the same task as the gesture and the first keys land in the code (R41).
  async function editCodeInPlace(blockEl, opts) {
    let o = opts || {};
    if (!isFencedCodeBlock(blockEl)) return false;
    const open = liveCodeEdit();
    if (open && open.blockEl === blockEl) { // pressed again before it was open: the caret goes there
      open.host.focus();
      const at = pressedOffset(o.pressed, open.drawn, open.fence.body);
      if (at !== null) placeCodeEditSelection(open, at, at);
      return true;
    }
    if (o.clientX !== undefined) o = Object.assign({ pressed: codePressAt(blockEl, o.clientX, o.clientY) }, o);
    // openRawEditor()'s Task G guard: resolve every other session BEFORE this
    // one registers, so the focusout that focusing the host raises finds
    // nothing to resolve (an untouched just-inserted block would otherwise be
    // cancelled, and discarded, by its own focus move).
    // v3.17.0 T9b (R57, T5 M5): and openDiagramPanel()'s blur first, for the
    // same reason. The language chip's press keeps focus where it was, and a
    // surface that keeps focus can open its burst again after the
    // resolution (measured: an empty new paragraph), so its focusout when the
    // host takes focus below resolved this brand-new, untouched edit — closed
    // in the gesture that opened it. The blur's own focusout starts that
    // resolution now, and the switchAwayFrom() below joins it. Only when
    // something outside the block held focus: a caller that arrives with
    // focus on BODY (the click router after its press, the Ctrl+S re-entry)
    // takes the path it took before.
    const ae = document.activeElement;
    // v3.43.0: that resolution may write the empty line an Enter left (a
    // blank row) and redraw this block: it is found again (refindBlock()).
    const seen = commitsSettled() && !renderState.blocksCommits ? captureBlockIdentity(blockEl) : null;
    const blurred = !!(ae && ae !== document.body && !blockEl.contains(ae) && typeof ae.blur === 'function');
    if (blurred) ae.blur();
    // v3.32.0: an island is found again in its quote's new drawing (the
    // switch below commits what was typed in that quote and redraws it).
    // Found again by its own fence (unique among the armed islands), never
    // by its quote's old start line or record: an Enter typed above it moves
    // that line, and the record read at the press can be the one in flight
    // (measured: Enter + Tab in a callout's list, then a press on the code of
    // the quote below it: the retry notice and no edit). An identical twin
    // gets the notice and a second try, as refindBlock()'s content match does.
    const islandFence = isQuoteCodeIsland(blockEl) ? blockEl.getAttribute('data-ed-fence') : null;
    if ((blurred && pageState.switching) || (pageState.activeEditor && pageState.activeEditor.blockEl !== blockEl) ||
        (pageState.currentBurst && pageState.currentBurst.blockEl !== blockEl)) {
      const ok = await switchAwayFrom();
      if (!ok) return true;
      if (!blockEl.isConnected && islandFence !== null) {
        const hits = Array.prototype.filter.call(document.querySelectorAll('.ed-quote-body.ed-wys-armed .ed-qcode'),
          (q) => q.getAttribute('data-ed-fence') === islandFence);
        if (hits.length === 1) blockEl = hits[0];
      }
      blockEl = refindBlock(blockEl, seen);
      if (!blockEl) { showError(DROPPED_GESTURE_MESSAGE, null, null); return true; }
      if (!isFencedCodeBlock(blockEl)) return false;
      if (o.clientX !== undefined) o = { offset: 0, pressed: o.pressed }; // that render may have moved the block under the point
    }
    const range = codeBlockRange(blockEl);
    const source = range.src.join('\n');
    const fence = codeEditLib.parseFence(range.src);
    const host = blockEl.firstElementChild;
    const body = fence.body.join('\n');
    let caret = pressedOffset(o.pressed, host.textContent, fence.body);
    if (caret === null) caret = o.offset || 0;
    caret = Math.max(0, Math.min(body.length, caret));
    const s = {
      blockEl, host, fence, lang: fence.info, body, source,
      blockId: range.blockId, startLine: range.startLine, endLine: range.endLine,
      prefix: range.prefix, island: !!range.quoteStart, quoteStart: range.quoteStart, index: range.index,
      history: carriedCodeEditHistory(o, body, caret) ||
        new codeEditLib.TextHistory({ text: body, selStart: caret, selEnd: caret }),
      originalHtml: host.innerHTML, drawn: host.textContent, shown: null, timer: null, composing: false,
      plainOnly: true, inflight: null, listeners: new AbortController(), editor: null,
      born: o.born === true ? { op: docState.stack.top() } : o.born || null,
    };
    // R23: the session by value in the raw box's shape, for a reconciliation
    // to reopen: the whole fenced block as it would be committed.
    s.editor = {
      blockEl,
      hasChanges: () => codeEditText(s) !== s.body || s.lang !== s.fence.info,
      snapshot: () => codeEditSnapshot(s),
      commitNow: () => commitCodeEdit(s),
      // D3: leaving keeps what was typed. resolveOpenSession() calls this only
      // when nothing changed, which is the commit's own cancel path.
      cancelNow: () => commitCodeEdit(s),
      reanchor: () => reanchorCodeEdit(s),
      end: () => endCodeEditVisual(s),
    };
    s.commit = () => commitCodeEdit(s);
    s.end = () => endCodeEditVisual(s);
    s.commitWithLang = (lang) => commitCodeEditWithLang(s, lang);
    pageState.activeEditor = s.editor;
    pageState.codeEditState = s;
    // v3.32.0: an island's quote body stops being an editing host while its
    // code is edited, so the host is the only one and no key, input or
    // focus event inside it reads as the quote's (every surface handler asks
    // closest('.ed-wys-armed')). endCodeEditVisual() gives it back.
    if (s.island) {
      const qbody = blockEl.closest('.ed-quote-body');
      qbody.removeAttribute('contenteditable');
      qbody.classList.remove('ed-wys-armed');
      qbody.setAttribute('data-ed-qcode-open', '');
      s.quoteBody = qbody;
    }
    host.setAttribute('contenteditable', 'plaintext-only');
    if (host.contentEditable !== 'plaintext-only') {
      host.setAttribute('contenteditable', 'true');
      s.plainOnly = false;
    }
    host.setAttribute('data-ed-code-edit', '');
    host.setAttribute('spellcheck', 'false');
    // The rendered body is kept when it already is exactly the text (no
    // flash of uncoloured code while the highlighter loads).
    const code = host.firstElementChild;
    if (host.childNodes.length === 1 && code && code.nodeName === 'CODE' &&
        code.textContent === body && body.charAt(body.length - 1) !== '\n') s.shown = body;
    else writeCodeEditHost(s, body);
    const on = { signal: s.listeners.signal };
    host.addEventListener('keydown', (e) => onCodeEditKeydown(s, e), on);
    host.addEventListener('input', () => { scheduleCodeEditTick(s); setDirty(); }, on);
    host.addEventListener('compositionstart', () => { s.composing = true; }, on);
    host.addEventListener('compositionend', () => { s.composing = false; scheduleCodeEditTick(s); }, on);
    host.addEventListener('paste', (e) => onCodeEditPaste(s, e), on);
    host.addEventListener('beforeinput', (e) => onCodeEditBeforeInput(s, e), on);
    host.focus({ preventScroll: o.clientX !== undefined || !!o.keepScroll });
    placeCodeEditSelection(s, caret, caret);
    ensureCodeHighlighter(s);
    showCodeChipsFor(blockEl, true);
    return true;
  }

  // v3.17.2 B4 (v3.17.0 final review M1): the Ctrl+S / language re-entry
  // hands the closing edit's own history to the one it opens, while the block
  // holds exactly the text that history ends on. Measured before: type, Ctrl+S,
  // and Ctrl+Z inside the reopened edit did nothing (a fresh history had
  // nothing to step back to).
  function carriedCodeEditHistory(o, body, caret) {
    const h = o.history;
    if (!h || o.historyText !== body) return null;
    h.push({ text: body, selStart: caret, selEnd: caret });
    return h;
  }

  function codeEditSnapshot(s) {
    const text = codeEditText(s);
    const sel = codeEditSel(s);
    const built = codeEditLib.buildFence({ indent: s.fence.indent, char: s.fence.char, open: s.fence.open,
      info: s.lang, body: text.split('\n') });
    return { blockId: s.blockId, range: null, startLine: s.startLine, endLine: s.endLine, source: quotePrefixed(s.source, s.prefix),
      value: quotePrefixed(built.join('\n'), s.prefix), caret: (s.prefix || '').length + built[0].length + 1 + (sel ? sel[0] : text.length) };
  }

  // openRawEditor()'s reanchor(), for a session a patch render kept on
  // screen: the block's id and lines again from the new `blocks`, only while
  // its lines are still exactly what the edit opened on. Otherwise the edit
  // ends visually as well (R27 (7)): the caller drops `activeEditor`, and a
  // host left contenteditable would be an editor nobody resolves.
  function reanchorCodeEdit(s) {
    const r = s.island && !s.blockEl.isConnected ? null : codeBlockRange(s.blockEl);
    if (r && r.src.join('\n') === s.source) {
      s.blockId = r.blockId;
      s.startLine = r.startLine;
      s.endLine = r.endLine;
      s.quoteStart = r.quoteStart;
      return true;
    }
    endCodeEditVisual(s);
    return false;
  }

  // Ends the edit on screen. `activeEditor` is cleared FIRST: taking the
  // attributes off and writing the host can blur it, and the focusout handler
  // must find no session to resolve (R1's order, as in openRawEditor()'s restore()). A
  // host still on screen gets its rendered HTML from the open back — a node
  // the patch kept is byte-identical by construction (R27 (6)).
  function endCodeEditVisual(s) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (pageState.codeEditState === s) pageState.codeEditState = null;
    disposeCodeEdit(s);
    hideCodeChips();
    showCodeChipsUnderPointer();
    const host = s.host;
    if (host.isConnected && host.hasAttribute('data-ed-code-edit')) {
      host.removeAttribute('contenteditable');
      host.removeAttribute('data-ed-code-edit');
      host.removeAttribute('spellcheck');
      host.innerHTML = s.originalHtml;
    }
    const qbody = s.quoteBody;
    if (qbody && qbody.isConnected && qbody.hasAttribute('data-ed-qcode-open')) {
      qbody.removeAttribute('data-ed-qcode-open');
      qbody.setAttribute('contenteditable', 'true');
      qbody.classList.add('ed-wys-armed');
    }
    setDirty(); // R47: an edit left unchanged reads clean again
  }

  // The cancel path: nothing to write. An untouched pristine insert (the
  // "/" / ＋ / toolbar skeleton) is taken away again, as the raw box's
  // cancelAndMaybeDiscard() does.
  async function cancelCodeEdit(s) {
    const wasPristine = !!(pageState.pristineInsert && pageState.pristineInsert.blockId === s.blockId);
    if (wasPristine) pageState.pristineInsert = null;
    endCodeEditVisual(s);
    if (wasPristine) return await discardPristineInsert();
    return true;
  }

  // One commit at a time per session: a second Esc while the render is out
  // joins the first.
  function runCodeEditCommit(s) {
    if (!s.inflight) {
      s.inflight = commitCodeEditBody(s).then((r) => { s.lastResult = r; return r; })
        .finally(() => { s.inflight = null; });
    }
    return s.inflight;
  }
  async function commitCodeEdit(s) {
    return (await runCodeEditCommit(s)) !== false;
  }
  // true, false (the render failed: rolled back, the edit stays open on its
  // text, the banner is up) or RENDER_SUPERSEDED.
  async function commitCodeEditBody(s) {
    if (s.timer) { clearTimeout(s.timer); s.timer = null; }
    const text = codeEditText(s);
    // R37: "unchanged" compares the body and the info string with what was
    // parsed at the open, never rebuilt lines (an unterminated fence rebuilds
    // with its closing line, which is a repair only when something changed).
    // Fix round 1 (R49, M1): asked BEFORE the reconcile guard, like the raw
    // box's cancel path — leaving an untouched edit writes nothing, so it
    // never starts a reconciliation that would reopen it as a raw box.
    if (text === s.body && s.lang === s.fence.info) return await cancelCodeEdit(s);
    if (renderState.blocksCommits) {
      if (!renderState.reconcilePromise) startReconcileRender();
      return false;
    }
    // D10: the fence char and the info string are kept; the fence grows past
    // the longest run of its char in the body.
    const built = codeEditLib.buildFence({ indent: s.fence.indent, char: s.fence.char, open: s.fence.open,
      info: s.lang, body: text.split('\n') });
    const r = await commitFencedRangeAndRender(s.startLine, s.endLine, quotePrefixed(built.join('\n'), s.prefix));
    if (r === null) return await cancelCodeEdit(s);
    if (r === false || r === RENDER_SUPERSEDED) return r;
    endCodeEditVisual(s);
    return true;
  }

  // D7 / R11: the text and the new language as ONE op, then the edit opens
  // again on the re-rendered block at the same caret offset. T3's language
  // chip calls this.
  function commitCodeEditWithLang(s, lang) {
    return commitCodeEditAndReenter(s, { lang });
  }

  return {
    isFencedCodeBlock, codePressAt, liveCodeEdit, codeEditText, codeEditSel, placeCodeEditSelection,
    setCodeEditText, pushCodeEditHistory, codeEditEditResult, stepCodeEditHistory, leaveCodeEdit,
    editCodeInPlace, codeEditSnapshot, pressedOpen,
  };
}

return { create, codeEditBodyOffset };

});
