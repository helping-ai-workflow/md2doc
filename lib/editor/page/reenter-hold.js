'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageReenterHold` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageReenterHold = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Ctrl+S in the in-place code edit or a raw box, and a new language: the edit commits, its block is
// drawn again and the edit opens on it at the same caret. The keys typed while that render is out are
// held in order (`codeEditReenterHold` in client.js) and replayed into the edit, or given to the new
// paragraph whose gesture claimed them.
//
// State read: activeEditor.
// State written: pristineInsert, codeEditReenterHold.
// Document: blocks, lines.
// Flight state: add, dropRun, dropRunBehindFirst, held, take.
// Gives: commitCodeEditAndReenter, wireCodeEditReenterHold, claimReenterHold, releaseReenterHold,
//   claimedAnchor, commitRawBoxAndReenter, drainHeldKeysIntoCodeEdit.
function create(page) {
  const {
    pageState, docState, contentEl, switchAwayFrom, setDirty, showNotice, showUnexpectedFailure,
    RENDER_SUPERSEDED, flightState, FLIGHT_DROPPED_MESSAGE, scheduleFlightFlush,
    activeFlightSurface, selectionSnapshotIn, flightTagOf, caretMoveForKey, autoSize, openRawEditor,
    codeEditLib, liveCodeEdit, codeEditText, codeEditSel, setCodeEditText, pushCodeEditHistory,
    codeEditEditResult, leaveCodeEdit, editCodeInPlace, codeEditSnapshot, pressedBlockOf,
    codeBlockRange, quoteCodeIslandAt, quotePrefixed, blockElById, blockElAtLine, settleCommits,
    saveAfterLastSave,
  } = page;

  // R48 (Ctrl+S) and R11 (a language pick): commit through switchAwayFrom()
  // (the same gate a click elsewhere uses), open the edit again on the block
  // at the same start line with the caret where it was, put back what was
  // typed meanwhile, then save when asked. A failed render leaves the edit
  // open (R27 (3)), and the held keys go into it; a superseded one leaves no
  // block to open on, so the held keys are dropped with the notice. Under a
  // claim (v3.17.15 R1, claimReenterHold()) neither: the keys held before it
  // go with the notice, and the claiming gesture takes the rest.
  // v3.17.0 T9b: a held Ctrl+S is a key in that order like the others
  // (Task 2 re-review: as a flag it reopened the edit after a held Esc).
  // Ahead of any leave it saves what was typed before it: this runs again on
  // the reopened edit, `opts.carry` taking the keys after it there. After a
  // leave it saves once the leave has landed, and the edit stays closed.
  // Every save from here goes after the one already out
  // (saveAfterLastSave()), never alongside it. A press that put the caret in
  // another text surface, or landed on another block (v3.17.14 R4), while the
  // render was out (`clickedAway`) ends the re-entry: nothing opens again or takes focus back, and keys held before
  // that press have nowhere to go (the notice).
  async function commitCodeEditAndReenter(s, opts) {
    const sel = codeEditSel(s);
    const caret = sel ? sel[0] : codeEditText(s).length;
    const startLine = s.startLine;
    if (opts.lang !== undefined) s.lang = codeEditLib.setFenceLang(s.lang, opts.lang);
    const history = s.history;
    const historyText = codeEditText(s);
    // v3.17.2 B5 (v3.17.0 final review M2): the block opened again is the one
    // this commit leaves at `startLine` — its lines read as what was written
    // (or, unchanged, as what was there). An untouched "/" insert is
    // discarded on save (R19), so nothing of its own is left to open, and the
    // block that moved up into its line is someone else's. Measured before:
    // Ctrl+S on the untouched insert opened the code block below it, and the
    // next keys went into that block.
    // v3.18.0 K10 (v3.17.16 R4 for every kind): a save is not leaving. An
    // untouched "/" insert saved with Ctrl+S stops being pristine, so the
    // commit below keeps its skeleton and the edit opens on it again, as an
    // untouched heading or table does (pristineItemSurvivesSave()). Measured
    // before: "/" 程式碼, Ctrl+S, W — the block was discarded and W went with
    // the notice. Only a change of language is not a save.
    const pristine = !!(pageState.pristineInsert && pageState.pristineInsert.blockId === s.blockId) && !s.editor.hasChanges();
    if (pristine && opts.save) pageState.pristineInsert = null;
    const discarding = pristine && !opts.save;
    const reopenAs = [codeEditSnapshot(s).value, quotePrefixed(s.source, s.prefix)];
    const hold = { keys: [], clickedAway: false, owner: s.blockEl };
    pageState.codeEditReenterHold = hold;
    let ok;
    try {
      ok = await switchAwayFrom();
    } finally {
      // v3.17.15 R1: a claimed hold is the claiming gesture's to release.
      if (pageState.codeEditReenterHold === hold && !hold.claimed) pageState.codeEditReenterHold = null;
    }
    const keys = (opts.carry || []).concat(hold.claimed ? hold.keys.slice(0, hold.claimed.at) : hold.keys);
    let target = liveCodeEdit() === s ? s : null;
    // The block this commit left at `startLine`, when it reads as what was
    // written (or, unchanged, as what was there).
    // v3.32.0: an island is looked for in the quote that starts where its
    // quote started (the quote's own first line never moves with its code).
    const landedEl = () => {
      const el = s.island ? quoteCodeIslandAt(s.quoteStart, s.index) : blockElAtLine(startLine);
      const r = el ? codeBlockRange(el) : null;
      const reads = r ? quotePrefixed(r.src.join('\n'), r.prefix) : null;
      return el && reopenAs.indexOf(reads) !== -1 ? el : null;
    };
    if (!target && ok && !hold.clickedAway && !hold.claimed && s.lastResult !== RENDER_SUPERSEDED && !discarding) {
      const el = landedEl();
      if (el && await editCodeInPlace(el, { offset: caret, keepScroll: true, history, historyText, born: s.born })) target = liveCodeEdit();
    }
    // v3.17.15 R1: for the claiming gesture, the block the edit left behind.
    if (hold.claimed) hold.landed = ok && s.lastResult !== RENDER_SUPERSEDED && !discarding ? landedEl() : null;
    if (ok && opts.save) saveAfterLastSave();
    if (!target || hold.clickedAway || hold.claimed) {
      if (keys.some((k) => k.kind !== 'save')) showNotice(FLIGHT_DROPPED_MESSAGE);
      if (ok && keys.some((k) => k.kind === 'save')) saveAfterLastSave();
      return !!ok;
    }
    const next = replayIntoCodeEdit(target, keys);
    if (next.rest) return commitCodeEditAndReenter(target, { save: true, carry: next.rest });
    if (next.leave) {
      const left = leaveCodeEdit(target);
      if (next.saveAfterLeave) left.then((landed) => { if (landed) saveAfterLastSave(); });
    }
    return !!ok;
  }

  // The hold itself: capture phase on the document, ahead of every other
  // keydown listener (the host's own included), so a held key changes
  // nothing on its way. Text keys, Enter, Tab, Backspace, caret moves and a
  // second Ctrl+S are kept in order; Esc / Ctrl+Enter leave after the replay;
  // anything else is dropped with the notice. An IME composition is not held
  // (its keydowns are isComposing): known limit.
  function wireCodeEditReenterHold() {
    // v3.17.0 T9b: a press on a text surface (a paragraph, heading, list
    // item or cell) puts the caret there; the hold stops at it. A press on
    // the margin or chrome does not place a caret, and the keys stay held
    // for the edit.
    // v3.17.14 R4 (final review I-1): a press on ANOTHER block (`owner` is
    // the one being re-entered; a quote, code or diagram block places no
    // caret either) stops it too. Its own open resolves the edit the
    // re-entry would have reopened, so the keys held after it went into the
    // first block and were committed there (`> AlphaxW`), silently. The
    // diagram panel's hold has no `owner` and keeps the T9b rule.
    document.addEventListener('mousedown', (e) => {
      const hold = pageState.codeEditReenterHold;
      if (!hold || hold.clickedAway || e.button !== 0) return;
      const t = e.target;
      if (t && t.closest && t.closest('.ed-wys-armed, .ed-wys-cell')) { hold.clickedAway = true; return; }
      if (!hold.owner) return;
      // R4c: an allow-list. Only a press on the edit's own block (its chips
      // included) or on chrome that belongs to no block keeps the keys held;
      // a deny-list of other blocks' body-mounted controls missed one per
      // review round (the code chips, then the table bars).
      const block = pressedBlockOf(t);
      if (block ? block !== hold.owner : !neutralPress(t)) hold.clickedAway = true;
    }, true);
    document.addEventListener('keydown', (e) => {
      const hold = pageState.codeEditReenterHold;
      if (!hold || hold.clickedAway || e.isComposing || e.keyCode === 229) return;
      // v3.17.0 T5: the diagram panel's textarea stays on screen, focused,
      // while its Ctrl+S render is out; what is typed there is its own (the
      // panel carries it over). Only keys that land elsewhere are held.
      // v3.17.16 I2: until a claim. The press that claimed it kept focus in
      // the textarea (it preventDefaults), and what is typed from it on is
      // the new paragraph's, not the panel's.
      if (hold.passTarget && e.target === hold.passTarget && !hold.claimed) return;
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      const mod = e.ctrlKey || e.metaKey;
      let entry;
      if (e.key === 'Escape' || (e.key === 'Enter' && mod)) entry = { kind: 'leave', esc: e.key === 'Escape' };
      else if (mod && !e.altKey && !e.shiftKey && (e.key === 's' || e.key === 'S')) entry = { kind: 'save' };
      else if (e.key === 'Enter' && !e.altKey) entry = { kind: 'enter' };
      else if (e.key === 'Tab' && !mod && !e.altKey) entry = { kind: e.shiftKey ? 'dedent' : 'tab' };
      else if (e.key === 'Backspace' && !mod && !e.altKey) entry = { kind: 'backspace' };
      else if (e.key.length === 1 && !mod && !e.altKey) entry = { kind: 'insert', data: e.key };
      else if (caretMoveForKey(e)) {
        entry = { kind: 'move', key: e.key, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey };
      } else entry = { kind: 'drop' };
      e.preventDefault();
      e.stopImmediatePropagation();
      if (entry) hold.keys.push(entry);
    }, true);
  }

  // R4c: a press that keeps a re-entry's keys held although it is on no
  // block: the page itself, the content column's own margin, the toolbar and
  // its body-mounted menus (H▾), the theme toggle (switching the theme is not
  // leaving) and the notice / banner cards.
  function neutralPress(t) {
    if (!t || t === document.documentElement || t === document.body || t === contentEl) return true;
    return !!(t.closest && t.closest('.ed-toolbar, .ed-toolbar-menu, .md2doc-theme-toggle, .ed-conflict'));
  }

  // v3.17.15 R1 (K7): two neutral presses start a paragraph, and the keys
  // typed after them are the paragraph's: the press below the last block
  // (clickBelowOnMousedown()) and the toolbar's 在上方／在下方插入 (since
  // v3.17.16 K9 also 分隔線 and 表格, whose keys are the new block's). Measured
  // before: the re-entry kept those keys held and opened the box again with
  // them in it (`> AlphaxW`), or the new paragraph's focus then took the
  // reopened box down and W went with it. Such a gesture claims the hold
  // (raw box, code edit and, since v3.17.16 I2, diagram panel re-entries:
  // the ones with an `owner` or a `panel`): the
  // re-entry no longer opens again, the keys held before the claim go with
  // the notice (as for a press on another block), and the keys held from the
  // claim on stay held until the gesture has focused its paragraph.
  // releaseReenterHold() then replays them there through the flight guard
  // (flushFlightBuffer()), so the "/" menu and the Markdown shortcuts see them
  // as typed, or into a raw box the gesture focused. The gesture
  // releases in a `finally`, landed or not.
  function claimReenterHold() {
    const hold = pageState.codeEditReenterHold;
    if (!hold || !(hold.owner || hold.panel) || hold.claimed) return null;
    hold.claimed = { at: hold.keys.length, editor: pageState.activeEditor };
    // v3.17.16 final review M1: from the claim on, a press on another block
    // ends the panel's hold too (R4c), as it does a box's; the keys after it
    // are that press's, never replayed into a box it opened.
    if (!hold.owner && hold.panel) hold.owner = hold.panel.blockEl;
    // A press that ended the re-entry earlier left the keys after it to
    // wherever it put the caret; from this press on they are held again.
    hold.clickedAway = false;
    return hold;
  }
  function releaseReenterHold(hold) {
    if (!hold || !hold.claimed || hold.released) return;
    hold.released = true;
    if (pageState.codeEditReenterHold === hold) pageState.codeEditReenterHold = null;
    // What was typed for the new block waits behind its press (typeAhead()). The box still open:
    // the write failed, there is no new block, and it is not the box's.
    const open = hold.clickedAway || activeFlightSurface() ? null : focusedRawBox();
    if (open && open === hold.claimed.editor && flightState.held.length && flightState.held[0].waits &&
        flightState.dropRunBehindFirst()) showNotice(FLIGHT_DROPPED_MESSAGE);
    const keys = hold.keys.splice(hold.claimed.at);
    if (!keys.length) return;
    // Final review I1: a press after the claim that ended it (on another
    // block or text surface, `clickedAway`) took the caret there, so the keys
    // held between the claim and that press are the new paragraph's no
    // longer — the R4 rule. Before: they replayed after that press's own
    // positioned entry, at the selection it had restored (`PrZWev.`), silently.
    const surface = hold.clickedAway ? null : activeFlightSurface();
    // v3.17.16 K9: a raw box the gesture focused is no flight surface; the keys
    // go into it as typed there with no render out. (分隔線 leaves its rule
    // selected: the keys have nowhere to go, and the notice says so.)
    // Only a box the gesture opened: a failed render leaves the re-entered
    // box itself open and focused, and its keys are not the box's (measured
    // on ff667cc: `> AlphaxW`, the v31715 failed-render row).
    let box = surface || hold.clickedAway ? null : focusedRawBox();
    if (box && (box === hold.claimed.editor || box.blockEl === hold.owner)) box = null;
    if (box) {
      const next = replayIntoRawBox(box, keys);
      if (next.rest) commitRawBoxAndReenter(box, { save: true, carry: next.rest }).catch(showUnexpectedFailure);
      else if (next.leave) {
        const left = box.leave(next.leave.esc);
        if (next.saveAfterLeave) left.then((landed) => { if (landed) saveAfterLastSave(); });
      }
      return;
    }
    if (!surface) {
      if (keys.some((k) => k.kind !== 'save')) showNotice(FLIGHT_DROPPED_MESSAGE);
      if (keys.some((k) => k.kind === 'save')) saveAfterLastSave();
      return;
    }
    // The first one is positioned at the caret the gesture placed, so the run
    // never continues from a selection an earlier entry in the buffer restored.
    const pos = flightTagOf(selectionSnapshotIn(surface));
    let dropped = false;
    let first = true;
    keys.forEach((k) => {
      const en = flightEntryOfHeldKey(k);
      if (!en) { dropped = true; return; }
      if (first) { en.pos = pos; first = false; }
      flightState.add(en);
    });
    if (dropped) showNotice(FLIGHT_DROPPED_MESSAGE);
    scheduleFlightFlush();
  }
  // The raw box that has focus, when one does.
  function focusedRawBox() {
    const ed = pageState.activeEditor;
    const ta = ed && ed.kind === 'raw' && ed.blockEl.isConnected ? ed.blockEl.querySelector('.ed-raw') : null;
    return ta && document.activeElement === ta ? ed : null;
  }
  // The block the claimed re-entry's commit left behind, once it has landed
  // (null: it failed, was superseded or took the block away).
  async function claimedAnchor(hold) {
    await settleCommits();
    return hold.landed && hold.landed.isConnected ? hold.landed : null;
  }
  // A key the re-entry held, as the flight guard holds the same key (a
  // continuation entry: it replays at the selection the gesture placed).
  function flightEntryOfHeldKey(k) {
    const key = (name, mods) => Object.assign({ kind: 'key', key: name, shiftKey: false, ctrlKey: false,
      altKey: false, metaKey: false, pos: null, hint: null }, mods);
    switch (k.kind) {
      case 'insert': return { kind: 'text', data: k.data, pos: null, hint: null };
      case 'enter': return key('Enter');
      case 'tab': return key('Tab');
      case 'dedent': return key('Tab', { shiftKey: true });
      case 'backspace': return key('Backspace');
      case 'move': return key(k.key, { shiftKey: k.shiftKey, ctrlKey: k.ctrlKey, altKey: k.altKey, metaKey: k.metaKey });
      case 'save': return key('s', { ctrlKey: true });
      case 'leave': return k.esc ? key('Escape') : key('Enter', { ctrlKey: true });
      default: return null;
    }
  }

  // The held keys into the reopened edit, in order, up to the first held
  // Ctrl+S ahead of any leave: `rest` is what came after it (null when there
  // was none), for the caller's next round. The caller runs the leave
  // (`leave`), and a Ctrl+S held after it (`saveAfterLeave`) saves once it
  // has landed.
  function replayIntoCodeEdit(s, keys) {
    let changed = false;
    let dropped = false;
    let leave = false;
    let saveAfterLeave = false;
    let rest = null;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.kind === 'save') {
        if (leave) { saveAfterLeave = true; continue; }
        rest = keys.slice(i + 1);
        break;
      }
      if (leave) { dropped = true; continue; }
      if (k.kind === 'leave') { leave = true; continue; }
      if (k.kind === 'drop') { dropped = true; continue; }
      if (k.kind === 'move') {
        const mv = caretMoveForKey(k);
        const sel = window.getSelection();
        if (mv && sel.modify) sel.modify(mv.extend ? 'extend' : 'move', mv.dir, mv.unit);
        continue;
      }
      const r = codeEditEditResult(s, k.kind, k.data);
      setCodeEditText(s, r.text, r.selStart, r.selEnd);
      changed = true;
    }
    if (changed) pushCodeEditHistory(s);
    if (dropped) showNotice(FLIGHT_DROPPED_MESSAGE);
    return { leave, saveAfterLeave, rest };
  }

  // v3.17.14 R1 / R2 (K4): Ctrl+S in a raw box. The box commits through
  // switchAwayFrom() with the keys typed meanwhile held (the code edit's
  // re-entry hold above), opens again on the block at the same start line with
  // the caret where it was, the held keys go into it, and the save is sent.
  // A failed render leaves the box open on its text (commit()'s own rule) and
  // the held keys go into that box — except under a claim (v3.17.15 R1): the
  // keys held before it go with the notice, the claiming gesture takes the rest. Nothing opens again when the commit took
  // the block away (an emptied box, an untouched insert discarded), when the
  // render was superseded or a press landed on another block or text surface
  // meanwhile (R4); held keys then go with the notice, never silently.
  async function commitRawBoxAndReenter(ed, opts) {
    const snap = ed.snapshot();
    const live = ed.blockEl.querySelector('.ed-raw');
    const selEnd = live ? live.selectionEnd : snap.caret;
    const untouched = !ed.hasChanges();
    // v3.18.0 K10: as in commitCodeEditAndReenter() — an untouched "/" 引用
    // saved with Ctrl+S keeps its `>` and the box opens on it again.
    if (opts.save && untouched && pageState.pristineInsert && pageState.pristineInsert.blockId === snap.blockId) pageState.pristineInsert = null;
    const discarding = !!(pageState.pristineInsert && pageState.pristineInsert.blockId === snap.blockId) && untouched;
    const hold = { keys: [], clickedAway: false, owner: ed.blockEl };
    pageState.codeEditReenterHold = hold;
    let ok;
    try {
      ok = await switchAwayFrom();
    } finally {
      // v3.17.15 R1: a claimed hold is the claiming gesture's to release.
      if (pageState.codeEditReenterHold === hold && !hold.claimed) pageState.codeEditReenterHold = null;
    }
    const keys = (opts.carry || []).concat(hold.claimed ? hold.keys.slice(0, hold.claimed.at) : hold.keys);
    // A failed render leaves the box open on its text (ok false). Review M2:
    // only then — a superseded commit also leaves `activeEditor` on the box,
    // but the newer render takes it down, and keys put into it would go too.
    let target = !ok && pageState.activeEditor === ed && ed.blockEl.isConnected && ed.blockEl.querySelector('.ed-raw') ? ed : null;
    if (!target && ok && !hold.clickedAway && !hold.claimed && ed.lastResult !== RENDER_SUPERSEDED && !discarding) {
      target = await reopenRawBoxAt(snap, selEnd, untouched ? ed.seed : null);
    }
    // v3.17.15 R1: for the claiming gesture, the block the box left behind.
    if (hold.claimed) {
      const landing = ok && ed.lastResult !== RENDER_SUPERSEDED && !discarding ? rawBoxLandingAt(snap) : null;
      hold.landed = landing ? landing.el : null;
    }
    if (ok && opts.save) saveAfterLastSave();
    if (!target || hold.clickedAway || hold.claimed) {
      if (keys.some((k) => k.kind !== 'save')) showNotice(FLIGHT_DROPPED_MESSAGE);
      if (ok && keys.some((k) => k.kind === 'save')) saveAfterLastSave();
      return !!ok;
    }
    const next = replayIntoRawBox(target, keys);
    if (next.rest) return commitRawBoxAndReenter(target, { save: true, carry: next.rest });
    if (next.leave) {
      const left = target.leave(next.leave.esc);
      if (next.saveAfterLeave) left.then((landed) => { if (landed) saveAfterLastSave(); });
    }
    return !!ok;
  }

  // R1 / R2: the box opens again where the committed text now starts, when
  // the lines there read as what the box held (written, or unchanged). The
  // block's own box when that block is exactly those lines; otherwise (a blank
  // line typed in it made two blocks, or the box was a ⠿ span) a box over
  // those lines as an explicit range, the ⠿ MD 原始碼 span shape.
  // v3.17.15 R1: the block the box's committed text now starts, with what it
  // reads and the record that owns it; null when the lines there read as
  // neither what the box held nor what it opened on.
  function rawBoxLandingAt(snap) {
    const start = snap.startLine;
    const reads = (text) => docState.lines.slice(start - 1, start - 1 + text.split('\n').length).join('\n') === text;
    const text = reads(snap.value) ? snap.value : (reads(snap.source) ? snap.source : null);
    if (text === null) return null;
    // Review M3: the record that owns its lines (`- - b` gives the outer item
    // an inverted record at the same start line; blockElAtLine() takes that).
    const rec = docState.blocks.find((b) => b.startLine === start && b.endLine >= b.startLine) || null;
    const el = rec ? blockElById(rec.id) : null;
    return el ? { el, rec, text } : null;
  }
  async function reopenRawBoxAt(snap, selEnd, seed) {
    const start = snap.startLine;
    const landing = rawBoxLandingAt(snap);
    if (!landing) return null;
    const { el, rec, text } = landing;
    const n = text.split('\n').length;
    const own = !snap.range && rec.endLine - rec.startLine + 1 === n;
    await openRawEditor(el, own ? undefined : { startLine: start, endLine: start + n - 1 },
      seed && text === snap.source ? seed : undefined);
    const ed = pageState.activeEditor;
    const ta = ed && ed.kind === 'raw' && ed.blockEl.isConnected ? ed.blockEl.querySelector('.ed-raw') : null;
    if (!ta || document.activeElement !== ta) return null;
    const len = ta.value.length;
    const a = Math.max(0, Math.min(len, snap.caret));
    ta.setSelectionRange(a, Math.max(a, Math.min(len, selEnd)));
    ed.reentered = true;
    return ed;
  }

  // R1: the held keys into the reopened box, in order, as
  // drainHeldKeysIntoRawBox() puts them: text as typed, Enter as a line break,
  // Backspace as one character back, and a plain ← / → moves the caret. Up to
  // the first held Ctrl+S ahead of any leave (`rest`, for the caller's next
  // round); a held Esc / Ctrl+Enter is the box's own leave (`leave`), and a
  // Ctrl+S after it saves once it has landed. Any other key, or a key after
  // the leave, is dropped with the notice.
  function replayIntoRawBox(ed, keys) {
    const ta = ed.blockEl.querySelector('.ed-raw');
    let changed = false;
    let dropped = false;
    let leave = null;
    let saveAfterLeave = false;
    let rest = null;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.kind === 'save') {
        if (leave) { saveAfterLeave = true; continue; }
        rest = keys.slice(i + 1);
        break;
      }
      if (leave) { dropped = true; continue; }
      if (k.kind === 'leave') { leave = { esc: k.esc }; continue; }
      const a = ta.selectionStart;
      const b = ta.selectionEnd;
      if (k.kind === 'insert') ta.setRangeText(k.data, a, b, 'end');
      else if (k.kind === 'enter') ta.setRangeText('\n', a, b, 'end');
      else if (k.kind === 'backspace') {
        if (a !== b) ta.setRangeText('', a, b, 'end');
        else if (a > 0) ta.setRangeText('', a - 1, a, 'end');
      } else if (k.kind === 'move' && !k.shiftKey && !k.ctrlKey && !k.altKey && !k.metaKey &&
          (k.key === 'ArrowLeft' || k.key === 'ArrowRight')) {
        const at = a !== b ? (k.key === 'ArrowLeft' ? a : b)
          : Math.max(0, Math.min(ta.value.length, a + (k.key === 'ArrowLeft' ? -1 : 1)));
        ta.setSelectionRange(at, at);
        continue;
      } else { dropped = true; continue; }
      changed = true;
    }
    if (changed) { autoSize(ta); setDirty(); }
    if (dropped) showNotice(FLIGHT_DROPPED_MESSAGE);
    return { leave, saveAfterLeave, rest };
  }

  // R28: the keys held while the ``` shortcut's render was out (typed into
  // the paragraph it replaced) go into the new edit, in order, before the
  // gesture's flight ends: text as typed, Enter as a newline with the line's
  // indent, Backspace as one character back. A held Escape or Ctrl/Cmd+Enter
  // (the `rawBoxOnly` entries, R66 / R68) commits and leaves. The first other
  // held key stops the drain, and it and the rest of its run are dropped with
  // the notice; an entry a click positioned elsewhere stops it and is left to
  // the ordinary flush. One history step for all of it.
  function drainHeldKeysIntoCodeEdit() {
    const s = liveCodeEdit();
    if (!s || document.activeElement !== s.host) return;
    let changed = false;
    let leave = false;
    while (flightState.held.length) {
      const en = flightState.held[0];
      if (en.pos || en.opens) break;
      const plain = en.kind === 'key' && !en.ctrlKey && !en.metaKey && !en.altKey;
      let r = null;
      if (en.kind === 'text') r = codeEditEditResult(s, 'insert', en.data);
      else if (plain && en.key === 'Enter') r = codeEditEditResult(s, 'enter');
      else if (plain && !en.shiftKey && en.key === 'Backspace') r = codeEditEditResult(s, 'backspace');
      else if (en.rawBoxOnly) { flightState.take(); leave = true; break; }
      else {
        flightState.dropRun();
        showNotice(FLIGHT_DROPPED_MESSAGE);
        break;
      }
      setCodeEditText(s, r.text, r.selStart, r.selEnd);
      flightState.take();
      changed = true;
    }
    if (changed) pushCodeEditHistory(s);
    if (leave) leaveCodeEdit(s);
  }

  return {
    commitCodeEditAndReenter, wireCodeEditReenterHold, claimReenterHold, releaseReenterHold,
    claimedAnchor, commitRawBoxAndReenter, drainHeldKeysIntoCodeEdit,
  };
}

return { create };

});
