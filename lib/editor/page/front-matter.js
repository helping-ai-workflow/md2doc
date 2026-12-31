'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageFrontMatter` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageFrontMatter = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 文件資訊 (the front matter card) edited in place: one field a value, a new field, a
// field taken out. The lines it writes are the pure lib/editor/front-matter-edit.js's.
//
// Document: blocks, lines.
// Render state: blocksCommits, reconcilePromise.
// Flight state: opening.
// State read: currentBurst, switching.
// State written: activeEditor.
// Gives: armFrontMatter, fmEditHasUncommittedText, resolveForSave.
function create(page) {
  const {
    pageState, renderState, docState, flightState, switchAwayFrom, setDirty, showNotice, showUnexpectedFailure, RENDER_SUPERSEDED,
    startReconcileRender, openRawEditor, commitFencedRangeAndRender,
    trackStructuralKey, blockRecOf, liveForPress, typeAhead, offsetInSurface, restoreSelection, commitsSettled, settleCommits,
  } = page;

  // ── v3.29.0 (1): 文件資訊 edited in place ───────────────────────────────
  // The front matter card (lib/md2doc.js frontMatterEditHtml()) is redrawn at
  // arm time from the block's own source lines (front-matter-edit.js
  // fieldsOf()): one row per key, 標題 included, each value an editable
  // plain-text field (approved preview X94XUfMDx519XZ6gWXeLY7, 1). A nested
  // value (a list, several lines) is shown as it is written and opens the raw
  // box. A field is an `activeEditor` session like the in-place code edit:
  // leaving it (a press elsewhere, Enter, Tab, a save) writes ONE line,
  // `key: value` (fieldLine(), quoted when YAML needs it), as one undo step;
  // every other line of the block stays as it is. Esc puts the field back.
  // Enter and Tab go on to the next field, Shift+Tab to the previous one.
  const fmEdit = window.md2docFrontMatterEdit;
  let fmEditState = null;   // { blockEl, dd, line, key, before, … , editor }

  function armFrontMatter(blockEl) {
    const rec = blockRecOf(blockEl);
    if (!fmEdit || !rec || rec.endLine < rec.startLine) return;
    const parsed = fmEdit.fieldsOf(docState.lines.slice(rec.startLine - 1, rec.endLine));
    const dl = blockEl.querySelector('dl.doc-meta');
    if (!parsed || !dl) return;
    dl.textContent = '';
    const deletable = parsed.fields.length > 1;
    parsed.fields.forEach((f) => {
      // v3.29.0 (2B): each row is a display:contents wrapper, so a pointer
      // anywhere on it shows its × (the last field has none: a front matter
      // with no key is no front matter).
      const row = document.createElement('div');
      row.className = 'ed-fm-row';
      const dt = document.createElement('dt');
      dt.textContent = f.label;
      dt.setAttribute('data-fm-line', String(f.line));
      const dd = document.createElement('dd');
      dd.setAttribute('data-fm-line', String(f.line));
      if (f.nested) {
        dd.className = 'ed-fm-lock';
        dd.tabIndex = 0;
        dd.textContent = f.value;
      } else {
        dd.className = 'ed-fm-field';
        dd.setAttribute('contenteditable', 'plaintext-only');
        if (dd.contentEditable !== 'plaintext-only') dd.setAttribute('contenteditable', 'true');
        dd.setAttribute('spellcheck', 'false');
        dd.setAttribute('data-fm-key', f.key);
        dd.textContent = f.value;
      }
      row.appendChild(dt);
      row.appendChild(dd);
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'ed-fm-del';
      del.textContent = '×';
      del.setAttribute('aria-label', '刪除這一列');
      del.setAttribute('data-fm-line', String(f.line));
      del.hidden = !deletable;
      row.appendChild(del);
      dl.appendChild(row);
    });
    // v3.29.0 (1A): a new field's name is typed in the new row itself.
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'ed-fm-add';
    add.textContent = '＋ 新增欄位';
    dl.appendChild(add);
    blockEl.setAttribute('data-ed-fm', '');
  }

  // The front matter block written back whole, with `edit` applied to its
  // lines (one commitRangeEdit, one undo step); every other line as it was.
  async function commitFmBlock(blockEl, edit) {
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return false;
    const ls = docState.lines.slice(rec.startLine - 1, rec.endLine);
    const parsed = fmEdit.fieldsOf(ls);
    if (!parsed) return false;
    const next = edit(ls.slice(), parsed);
    if (!next) return false;
    const r = await commitFencedRangeAndRender(rec.startLine, rec.endLine, next.join('\n'));
    return r === true;
  }

  // 2B: × takes the row's lines out (its nested lines with it).
  async function deleteFmRow(btn) {
    const line = Number(btn.getAttribute('data-fm-line'));
    const ok = await switchAwayFrom();
    if (!ok) return;
    const card = document.querySelector('.ed-block[data-ed-fm]');
    if (!card) return;
    await commitFmBlock(card, (ls, parsed) => {
      const f = parsed.fields.find((x) => x.line === line);
      if (!f || parsed.fields.length < 2) return null;
      ls.splice(f.line, f.last - f.line + 1);
      return ls;
    });
  }

  // 1A: the new row. DOM only until it is left with a name: its line goes in
  // right above the closing `---`. Left with no name, it is dropped.
  let fmNewState = null;   // { card, row, name, value, editor }
  async function openFmNewRow(card) {
    const live = await liveForPress(card);
    if (!live) return;
    const dl = live.querySelector('dl.doc-meta');
    const row = document.createElement('div');
    row.className = 'ed-fm-row ed-fm-new';
    const name = document.createElement('dt');
    name.className = 'ed-fm-name';
    name.setAttribute('contenteditable', 'plaintext-only');
    if (name.contentEditable !== 'plaintext-only') name.setAttribute('contenteditable', 'true');
    name.setAttribute('spellcheck', 'false');
    name.setAttribute('data-placeholder', '欄位名稱');
    name.setAttribute('aria-label', '欄位名稱');
    const value = document.createElement('dd');
    value.className = 'ed-fm-newval';
    value.setAttribute('contenteditable', name.getAttribute('contenteditable'));
    value.setAttribute('spellcheck', 'false');
    value.setAttribute('aria-label', '欄位的值');
    row.appendChild(name);
    row.appendChild(value);
    row.appendChild(document.createElement('span'));
    dl.insertBefore(row, dl.querySelector('.ed-fm-add'));
    const s = { card: live, row, name, value, editor: null, done: null };
    s.editor = {
      blockEl: live,
      hasChanges: () => fmFieldText(s.name).trim() !== '',
      snapshot: () => fmNewRowSnapshot(s),
      commitNow: () => finishFmNewRow(s),
      cancelNow: () => finishFmNewRow(s),
      reanchor: () => { dropFmNewRow(s); return false; },
      end: () => dropFmNewRow(s),
    };
    pageState.activeEditor = s.editor;
    fmNewState = s;
    name.focus();
  }
  function dropFmNewRow(s) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (fmNewState === s) fmNewState = null;
    if (s.row.parentNode) s.row.parentNode.removeChild(s.row);
    setDirty();
  }
  const fmNewKeyOf = (s) => fmFieldText(s.name).trim().replace(/[:#]/g, '').trim();
  // The block as it will be with the new line in it; null while the name is not one.
  function fmNewRowSnapshot(s) {
    const rec = blockRecOf(s.card);
    const key = fmNewKeyOf(s);
    if (!rec || !fmEdit.KEY_LINE.test(key + ':')) return null;
    const ls = docState.lines.slice(rec.startLine - 1, rec.endLine);
    const source = ls.join('\n');
    const parsed = fmEdit.fieldsOf(ls);
    if (!parsed) return null;
    ls.splice(parsed.close, 0, fmEdit.fieldLine(key, fmFieldText(s.value).trim()));
    const value = ls.join('\n');
    return { blockId: rec.id, range: null, startLine: rec.startLine, endLine: rec.endLine, source, value, caret: value.length };
  }
  function finishFmNewRow(s) {
    if (!s.done) {
      s.done = (async () => {
        const key = fmNewKeyOf(s);
        if (!key || !fmEdit.KEY_LINE.test(key + ':')) {
          dropFmNewRow(s);
          if (key) showNotice('欄位名稱要以文字開頭');
          return true;
        }
        const ok = await commitFmBlock(s.card, (ls, parsed) => {
          ls.splice(parsed.close, 0, fmEdit.fieldLine(key, fmFieldText(s.value).trim()));
          return ls;
        });
        // Not written: the row stays, with what was typed in it.
        if (!ok && s.row.isConnected && pageState.activeEditor === s.editor) { s.done = null; return false; }
        dropFmNewRow(s);
        return true;
      })();
    }
    return s.done;
  }
  function fmNewRowKeydown(e, s) {
    const inName = e.target === s.name;
    if (e.key === 'Escape') { e.preventDefault(); dropFmNewRow(s); return; }
    if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (!inName) { s.name.focus(); caretToEnd(s.name); }
      return;
    }
    if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      if (inName) { s.value.focus(); caretToEnd(s.value); return; }
      s.value.blur();
    }
  }

  function fmFieldText(dd) {
    return String(dd.textContent || '').replace(/ /g, ' ').replace(/[\r\n]+/g, ' ');
  }
  function fmEditHasUncommittedText() {
    try {
      const s = fmEditState;
      return !!s && pageState.activeEditor === s.editor && s.dd.isConnected && s.editor.hasChanges();
    } catch (e) { return false; }
  }
  function fmFieldAt(line) {
    return document.querySelector('.ed-block[data-ed-fm] .ed-fm-field[data-fm-line="' + line + '"]');
  }
  function caretToEnd(el) {
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // The field has the focus from the press on, and no edit yet: what is typed
  // while the text left behind is written waits (typeAhead()) and goes into the
  // field that write drew, where the press put the caret.
  async function startFmEdit(dd) {
    if (fmEditState && fmEditState.dd === dd && !fmEditState.inflight) return;
    if (pageState.switching || pageState.activeEditor || pageState.currentBurst || !commitsSettled() || flightState.opening) await typeAhead((still) => openFmFieldAfter(dd, still));
    else openFmField(dd);
  }
  async function openFmFieldAfter(dd, still) {
    const line = dd.getAttribute('data-fm-line');
    let at = null; // the selection in the field, as offsets
    const note = () => {
      const sel = window.getSelection();
      if (sel.rangeCount && dd.isConnected && dd.contains(sel.anchorNode) && dd.contains(sel.focusNode)) {
        at = [offsetInSurface(dd, sel.anchorNode, sel.anchorOffset), offsetInSurface(dd, sel.focusNode, sel.focusOffset)];
      }
    };
    document.addEventListener('selectionchange', note);
    try {
      if (pageState.switching) await pageState.switching;
      if (!commitsSettled()) await settleCommits(); // it draws the card anew
      if (!still()) return; // pressed elsewhere meanwhile: what is open is that press's
      if ((pageState.activeEditor || pageState.currentBurst) && !(await switchAwayFrom())) return;
      // What stood before it put the caret in a text (Enter's new line, words typed there): that is
      // left as by hand. Twice: the render that writes it gives the caret back to it.
      for (let i = 0; i < 2; i++) {
        if (!commitsSettled()) await settleCommits();
        const a = document.activeElement;
        if (a === dd || a === document.body) break;
        a.blur();
        if (!(await switchAwayFrom())) return;
      }
      if (!commitsSettled()) await settleCommits();
    } finally {
      document.removeEventListener('selectionchange', note);
    }
    if (!still()) return;
    if (document.activeElement === dd) { openFmField(dd); return; }
    const live = dd.isConnected ? dd : fmFieldAt(line); // an action before it put the caret in its block
    if (!live || live.getAttribute('data-fm-key') !== dd.getAttribute('data-fm-key')) return;
    focusFmField(live, at);
  }
  // At its turn already: opened here, where its focusin would wait behind the keys held.
  let focusing = false;
  function focusFmField(dd, at) {
    focusing = true;
    try { dd.focus(); } finally { focusing = false; }
    if (at) restoreSelection(dd, at[0], at[1]);
    else caretToEnd(dd);
    openFmField(dd);
  }
  function openFmField(dd) {
    const line = dd.getAttribute('data-fm-line');
    if (document.activeElement !== dd || pageState.activeEditor) return;
    const blockEl = dd.closest('.ed-block');
    const rec = blockRecOf(blockEl);
    if (!rec) return;
    const lineNo = rec.startLine + Number(line);
    const s = {
      blockEl, dd, key: dd.getAttribute('data-fm-key'), before: fmFieldText(dd),
      blockId: rec.id, startLine: rec.startLine, endLine: rec.endLine, lineNo,
      source: docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n'),
      sourceLine: docState.lines[lineNo - 1], inflight: null, editor: null,
    };
    s.editor = {
      blockEl, field: dd,
      hasChanges: () => fmFieldText(s.dd) !== s.before,
      snapshot: () => {
        const ls = s.source.split('\n');
        ls[s.lineNo - s.startLine] = fmEdit.fieldLine(s.key, fmFieldText(s.dd));
        const value = ls.join('\n');
        return { blockId: s.blockId, range: null, startLine: s.startLine, endLine: s.endLine, source: s.source,
          value, caret: value.length };
      },
      commitNow: () => commitFmEdit(s),
      cancelNow: () => commitFmEdit(s),
      reanchor: () => reanchorFmEdit(s),
      end: () => endFmEdit(s),
    };
    pageState.activeEditor = s.editor;
    fmEditState = s;
  }

  function reanchorFmEdit(s) {
    const raw = s.blockEl.getAttribute('data-block-id');
    const b = raw === null ? null : docState.blocks.find((x) => x.id === Number(raw));
    if (b && b.endLine >= b.startLine && docState.lines.slice(b.startLine - 1, b.endLine).join('\n') === s.source) {
      s.blockId = b.id;
      s.lineNo += b.startLine - s.startLine;
      s.startLine = b.startLine;
      s.endLine = b.endLine;
      return true;
    }
    endFmEdit(s);
    return false;
  }
  function endFmEdit(s) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (fmEditState === s) fmEditState = null;
    setDirty();
  }
  async function commitFmEdit(s) {
    if (!s.inflight) s.inflight = commitFmEditBody(s).finally(() => { s.inflight = null; });
    return (await s.inflight) !== false;
  }
  async function commitFmEditBody(s) {
    const v = fmFieldText(s.dd).trim();
    if (v === s.before.trim()) { endFmEdit(s); return true; }
    if (renderState.blocksCommits) {
      if (!renderState.reconcilePromise) startReconcileRender();
      return false;
    }
    if (docState.lines[s.lineNo - 1] !== s.sourceLine) { endFmEdit(s); return true; }
    const r = await commitFencedRangeAndRender(s.lineNo, s.lineNo, fmEdit.fieldLine(s.key, v));
    if (r === null) { endFmEdit(s); return true; }
    if (r === false || r === RENDER_SUPERSEDED) return r;
    endFmEdit(s);
    return true;
  }

  // Enter / Tab: this field is written, then the caret goes on to the next
  // (Shift+Tab: the previous) one. Past either end the card is left.
  function fmMove(dd, dir) { return typeAhead(() => moveFmField(dd, dir)); }
  async function moveFmField(dd, dir) {
    const fields = Array.prototype.slice.call(dd.closest('dl').querySelectorAll('.ed-fm-field'));
    const target = fields[fields.indexOf(dd) + dir];
    const targetLine = target ? target.getAttribute('data-fm-line') : null;
    fmMoving = true;
    try {
      dd.blur();
      await switchAwayFrom();
    } finally {
      fmMoving = false;
    }
    if (targetLine === null) return;
    if (!commitsSettled()) await settleCommits(); // the field opens at once then
    const live = fmFieldAt(targetLine);
    if (live) focusFmField(live, null);
  }
  let fmMoving = false;

  document.addEventListener('focusin', (e) => {
    const dd = e.target && e.target.closest ? e.target.closest('.ed-fm-field') : null;
    if (dd && !focusing) startFmEdit(dd).catch(showUnexpectedFailure);
  });
  // A save writes the field and leaves the caret in it: it is open again for the next key.
  async function resolveForSave() {
    const s = fmEditState;
    const sel = window.getSelection();
    const inField = s && document.activeElement === s.dd && s.dd.contains(sel.anchorNode) && s.dd.contains(sel.focusNode);
    const at = inField ? [offsetInSurface(s.dd, sel.anchorNode, sel.anchorOffset), offsetInSurface(s.dd, sel.focusNode, sel.focusOffset)] : null;
    const ok = await switchAwayFrom();
    if (!ok || !at || fmEditState) return ok;
    const live = s.dd.isConnected ? s.dd : fmFieldAt(s.dd.getAttribute('data-fm-line'));
    const a = document.activeElement;
    if (!live || (a !== live && a !== document.body)) return ok;
    if (a === live) openFmField(live);
    else focusFmField(live, at);
    return ok;
  }
  // Written some other way (an undo): the next key opens it.
  document.addEventListener('beforeinput', (e) => {
    const dd = e.target && e.target.closest ? e.target.closest('.ed-fm-field') : null;
    if (dd && !fmEditState) startFmEdit(dd).catch(showUnexpectedFailure);
  }, true);
  document.addEventListener('focusout', (e) => {
    const n = fmNewState;
    if (n && n.row.contains(e.target)) {
      if (e.relatedTarget && n.row.contains(e.relatedTarget)) return;
      switchAwayFrom();
      return;
    }
    const s = fmEditState;
    if (!s || e.target !== s.dd || fmMoving) return;
    // Into another field of the card: its focusin resolves this one.
    if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.ed-fm-field')) return;
    switchAwayFrom();
  });
  document.addEventListener('keydown', (e) => {
    const n = fmNewState;
    if (n && n.row.contains(e.target)) {
      if (!e.isComposing && e.keyCode !== 229) fmNewRowKeydown(e, n);
      return;
    }
    const dd = e.target && e.target.closest ? e.target.closest('.ed-fm-field') : null;
    if (!dd || e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      const s = fmEditState;
      if (s && s.dd === dd) { dd.textContent = s.before; endFmEdit(s); }
      dd.blur();
      return;
    }
    if (e.key === 'Enter' || (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey)) {
      e.preventDefault();
      trackStructuralKey(fmMove(dd, e.key === 'Tab' && e.shiftKey ? -1 : 1)).catch(showUnexpectedFailure);
    }
  }, true);
  document.addEventListener('mousedown', (e) => {
    if (e.target && e.target.closest && e.target.closest('.ed-fm-del, .ed-fm-add, .ed-fm-lock')) e.preventDefault();
  }, true);
  // A press on a label puts the caret in its value; a nested value opens the
  // raw box. Nothing else in the card opens anything.
  document.addEventListener('click', (e) => {
    const card = e.target && e.target.closest ? e.target.closest('.ed-block[data-ed-fm]') : null;
    if (!card) return;
    const dt = e.target.closest('dt[data-fm-line]');
    if (dt) {
      const dd = card.querySelector('.ed-fm-field[data-fm-line="' + dt.getAttribute('data-fm-line') + '"]');
      if (dd) { dd.focus(); caretToEnd(dd); }
      return;
    }
    const lock = e.target.closest('.ed-fm-lock');
    if (lock) { openFmRawLater(lock, card); return; }
    // After the dispatch, for the reason openFmRawLater() gives. Tracked from
    // the press on, like a toolbar press (trackToolbarEdit(), v3.27.1), so a
    // save or an export right after it waits for the row it writes.
    const del = e.target.closest('.ed-fm-del');
    if (del) { trackStructuralKey(afterDispatch().then(() => deleteFmRow(del))).catch(showUnexpectedFailure); return; }
    if (e.target.closest('.ed-fm-add')) trackStructuralKey(typeAhead(() => afterDispatch().then(() => openFmNewRow(card)))).catch(showUnexpectedFailure);
  });
  document.addEventListener('keydown', (e) => {
    const lock = e.target && e.target.closest ? e.target.closest('.ed-fm-lock') : null;
    if (!lock || e.key !== 'Enter') return;
    e.preventDefault();
    openFmRawLater(lock, lock.closest('.ed-block'));
  }, true);
  // After the event's dispatch: the click delegator's own listener runs after
  // this one, with a microtask checkpoint between them, and a raw box opened
  // in that checkpoint emptied the card under it — the delegator then read
  // the press as one outside any block and cancelled the box.
  function afterDispatch() { return new Promise((r) => setTimeout(r, 0)); }
  function openFmRawLater(lock, card) {
    lock.blur();
    typeAhead(() => afterDispatch().then(() => liveForPress(card)).then((live) => (live ? openRawEditor(live) : null))).catch(showUnexpectedFailure);
  }

  return {
    armFrontMatter, fmEditHasUncommittedText, resolveForSave,
  };
}

return { create };

});
