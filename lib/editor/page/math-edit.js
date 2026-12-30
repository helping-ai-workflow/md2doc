'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageMathEdit` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageMathEdit = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Formulas edited in place: a $$ block as its source with the drawing under it, and
// the small field over a formula inside a line. An edit the file could not read back as
// a formula is held: the field stays open with it.
//
// Document: blocks, lines.
// Render state: blocksCommits, reconcilePromise.
// State read: currentBurst.
// State written: activeEditor.
// Gives: isMathBlock, mathEditHasUncommittedText, editMathInPlace, mathPopHeld, mathFieldHeld, followMathPop,
//   mathEditState, mathPopState.
function create(page) {
  const {
    pageState, renderState, docState, keepMd, contentEl, switchAwayFrom, leaveBurst, setDirty, showNotice, showUnexpectedFailure,
    RENDER_SUPERSEDED, loadDiagramEngine, startReconcileRender,
    commitFencedRangeAndRender, startBurst, blockRecOf, ensureBurst, snapBurstIfActive,
    startTableBurst, toolbarTopInset, hideSelToolbar, closeLinkField, liveForPress, typeAhead, settleCommits,
  } = page;

  // ── v3.29.0 (3a): the display formula, edited in place ─────────────────
  // A `$$ … $$` block (type blockKatex) no longer opens the raw box on a
  // click (approved preview X94XUfMDx519XZ6gWXeLY7, 3a, Notion's equation
  // block): the formula stays where it is, a LaTeX field opens under it and
  // KaTeX redraws the formula as the person types; a LaTeX that does not parse
  // keeps the last good drawing and says why in red. Esc, Ctrl+Enter or a press
  // outside ends it and writes what the field holds, right or wrong (one undo
  // step; the `$$` lines are kept as they were). It is an `activeEditor`
  // session like the in-place code edit, so a save, an undo or a click
  // elsewhere resolves it the same way. The raw box is still the ⠿ menu's
  // MD 原始碼.
  let mathEditState = null;   // { blockEl, ta, err, … , editor }

  function isMathBlock(blockEl) {
    return !!blockEl && blockEl.getAttribute('data-block-type') === 'blockKatex' &&
      blockEl.getAttribute('data-block-id') !== null && !!blockEl.querySelector('.katex-display, .katex-error');
  }
  // What leaving the field writes; an emptied one leaves the formula as it was.
  const mathEditText = (s) => (s.ta.value.trim() === '' ? s.body : s.ta.value);
  const mathEditMd = (s, tex) => [s.parsed.open].concat(tex.split('\n'), [s.parsed.close]).join('\n');
  // Text that would not read back as this one formula is never written: the
  // field stays open on it.
  const mathEditHeld = (s) => mathEditText(s) !== s.body && keepMd.readsAsFormula(s.source, true) &&
    !keepMd.readsAsFormula(mathEditMd(s, mathEditText(s)), true);
  // KaTeX's own words for a `$` it lets pass (`\\text{a$b$}`) and the file cannot hold.
  const mathError = (tex, display, held) => katexMarkup(tex, display).error || (held ? katexMarkup('$').error : '');
  function liveMathEdit() {
    const s = mathEditState;
    return s && s.blockEl.isConnected ? s : null;
  }
  function mathEditHasUncommittedText() {
    try {
      const s = mathEditState;
      return !!s && pageState.activeEditor === s.editor && s.blockEl.isConnected && s.editor.hasChanges();
    } catch (e) { return false; }
  }
  // `$$` / body lines / `$$`; null when the source is not that shape.
  function parseMathBlockSource(source) {
    const ls = String(source).split('\n');
    if (ls.length < 3) return null;
    const open = ls[0];
    const close = ls[ls.length - 1];
    if (!/^ {0,3}\${1,2}\s*$/.test(open) || open.trim() !== close.trim()) return null;
    return { open, close, body: ls.slice(1, -1).join('\n') };
  }

  // false: not a formula block this can open (the caller opens the raw box).
  async function editMathInPlace(blockEl, still) {
    if (!isMathBlock(blockEl)) return false;
    const open = liveMathEdit();
    if (open && open.blockEl === blockEl) { open.ta.focus(); return true; }
    blockEl = await liveForPress(blockEl, { still });
    if (!blockEl) return true;
    if (!isMathBlock(blockEl)) return false;
    try {
      await ensureKatexEngine();
    } catch (e) {
      return false;
    }
    if (!blockEl.isConnected || pageState.activeEditor || (still && !still())) return true;
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return false;
    const source = docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n');
    const parsed = parseMathBlockSource(source);
    if (!parsed) return false;
    const wrap = document.createElement('div');
    wrap.className = 'ed-mathblock-edit';
    const ta = document.createElement('textarea');
    ta.className = 'ed-mathblock-src';
    ta.setAttribute('aria-label', 'LaTeX');
    ta.setAttribute('spellcheck', 'false');
    ta.rows = Math.max(2, parsed.body.split('\n').length);
    ta.value = parsed.body;
    const err = document.createElement('div');
    err.className = 'ed-math-err';
    err.setAttribute('role', 'status');
    const legend = document.createElement('div');
    legend.className = 'ed-mathblock-legend';
    const l1 = document.createElement('span');
    l1.textContent = 'Esc 或點外面：完成';
    const l2 = document.createElement('span');
    l2.textContent = 'Ctrl+Enter：完成';
    legend.appendChild(l1);
    legend.appendChild(l2);
    wrap.appendChild(ta);
    wrap.appendChild(err);
    wrap.appendChild(legend);
    const display = blockEl.querySelector('.katex-display, .katex-error');
    const s = {
      blockEl, ta, err, wrap, display, originalHtml: display.outerHTML,
      parsed, body: parsed.body, good: parsed.body, source,
      blockId: rec.id, startLine: rec.startLine, endLine: rec.endLine,
      inflight: null, listeners: new AbortController(), editor: null,
    };
    s.editor = {
      blockEl,
      hasChanges: () => mathEditText(s) !== s.body,
      snapshot: () => {
        const value = mathEditMd(s, mathEditHeld(s) ? s.good : mathEditText(s));
        return { blockId: s.blockId, range: null, startLine: s.startLine, endLine: s.endLine, source: s.source,
          value, caret: value.length };
      },
      commitNow: () => commitMathEdit(s),
      cancelNow: () => commitMathEdit(s),
      reanchor: () => reanchorMathEdit(s),
      end: () => endMathEditVisual(s),
    };
    pageState.activeEditor = s.editor;
    mathEditState = s;
    blockEl.setAttribute('data-ed-math-edit', '');
    blockEl.appendChild(wrap);
    const on = { signal: s.listeners.signal };
    ta.addEventListener('input', () => { applyMathBlockInput(s); setDirty(); }, on);
    ta.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        switchAwayFrom();
      }
    }, on);
    ta.addEventListener('focusout', (e) => {
      if (mathEditState !== s || pageState.activeEditor !== s.editor) return;
      if (e.relatedTarget && blockEl.contains(e.relatedTarget)) return;
      switchAwayFrom();
    }, on);
    // A press on the formula or around the field keeps the focus in the field.
    blockEl.addEventListener('mousedown', (e) => { if (e.target !== ta) e.preventDefault(); }, on);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(ta.value.length, ta.value.length);
    return true;
  }

  function applyMathBlockInput(s) {
    const tex = s.ta.value;
    if (tex.trim() === '') { s.err.textContent = ''; return; }
    const held = mathEditHeld(s);
    if (!held) s.good = tex;
    const out = katexMarkup(tex, true);
    const error = mathError(tex, true, held);
    s.err.textContent = error ? 'LaTeX 有誤：' + error : '';
    if (error) return;
    const holder = document.createElement('div');
    holder.innerHTML = out.html;
    const fresh = holder.firstElementChild;
    if (fresh && s.display.isConnected) {
      s.display.parentNode.replaceChild(fresh, s.display);
      s.display = fresh;
    }
  }

  function reanchorMathEdit(s) {
    const raw = s.blockEl.getAttribute('data-block-id');
    const b = raw === null ? null : docState.blocks.find((x) => x.id === Number(raw));
    if (b && b.endLine >= b.startLine && docState.lines.slice(b.startLine - 1, b.endLine).join('\n') === s.source) {
      s.blockId = b.id;
      s.startLine = b.startLine;
      s.endLine = b.endLine;
      return true;
    }
    endMathEditVisual(s);
    return false;
  }

  function endMathEditVisual(s) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (mathEditState === s) mathEditState = null;
    s.listeners.abort();
    if (s.wrap.parentNode) s.wrap.parentNode.removeChild(s.wrap);
    s.blockEl.removeAttribute('data-ed-math-edit');
    if (s.display.isConnected && mathEditText(s) === s.body) {
      const holder = document.createElement('div');
      holder.innerHTML = s.originalHtml;
      if (holder.firstElementChild) s.display.parentNode.replaceChild(holder.firstElementChild, s.display);
    }
    setDirty();
  }

  async function commitMathEdit(s) {
    if (!s.inflight) {
      s.inflight = commitMathEditBody(s).finally(() => { s.inflight = null; });
    }
    return (await s.inflight) !== false;
  }
  async function commitMathEditBody(s) {
    if (mathEditText(s) === s.body) { endMathEditVisual(s); return true; }
    if (mathEditHeld(s)) { s.ta.focus({ preventScroll: true }); return false; }
    if (renderState.blocksCommits) {
      if (!renderState.reconcilePromise) startReconcileRender();
      return false;
    }
    const r = await commitFencedRangeAndRender(s.startLine, s.endLine, mathEditMd(s, mathEditText(s)));
    if (r === null) { endMathEditVisual(s); return true; }
    if (r === false || r === RENDER_SUPERSEDED) return r;
    endMathEditVisual(s);
    return true;
  }

  // ── v3.29.0 (3b): inline formula chips ──────────────────────────────────
  // On the edit page lib/md2doc.js draws an inline `$…$` as one atomic chip,
  // <span class="ed-math" data-md2doc-math="$…$" contenteditable="false">,
  // so the paragraph (heading, item, cell) around it stays editable in place:
  // the caret steps over the chip, Backspace removes it whole, and
  // inline-md.js writes its source back verbatim. A press on a chip opens
  // `.ed-mathpop` under it (approved preview X94XUfMDx519XZ6gWXeLY7, 3b): one
  // LaTeX field, the chip redrawn by KaTeX as the person types, a red line
  // while the LaTeX does not parse (the chip keeps its last good drawing, its
  // source is what was typed).
  // Enter, Esc or a press outside closes it. The change belongs to the
  // surface's burst, like the URL field's: one undo step ('mark-pre' / 'mark'
  // snaps), committed when the surface is left. Left empty it removes the formula.
  let mathPopState = null;   // { el, input, err, chip, surface, delim, display, tex0, changed }

  function mathPopOpen() { return !!mathPopState; }
  // The field holds LaTeX that would not read back as this one formula (it
  // ends in `\\`, or has a `$`). It is not written and the field stays open on
  // it; the chip keeps the last source that does.
  function mathPopHeld() {
    try { return !!mathPopState && mathPopState.held && mathPopState.chip.isConnected; } catch (e) { return false; }
  }
  function mathFieldHeld() {
    const s = liveMathEdit();
    return mathPopHeld() ? mathPopState.input : s && pageState.activeEditor === s.editor && mathEditHeld(s) ? s.ta : null;
  }

  function mathChipAt(t) {
    const chip = t && t.closest ? t.closest('.ed-math[data-md2doc-math]') : null;
    return chip && chip.closest('.ed-wys-armed, .ed-wys-cell') ? chip : null;
  }

  // `$…$` → { delim: '$', tex: '…' }; `$$…$$` (inline display) the same.
  function mathRawParts(raw) {
    const delim = raw.slice(0, 2) === '$$' && raw.length >= 4 ? '$$' : '$';
    return { delim, tex: raw.slice(delim.length, raw.length - delim.length) };
  }

  // KaTeX's markup for `tex`, or its parse error (without KaTeX's prefix).
  function katexMarkup(tex, display) {
    try {
      return { html: window.katex.renderToString(tex, { throwOnError: true, displayMode: !!display, strict: 'ignore' }) };
    } catch (e) {
      return { error: String((e && e.message) || e).replace(/^KaTeX parse error: /, '') };
    }
  }
  function ensureKatexEngine() {
    return window.katex ? Promise.resolve() : loadDiagramEngine('katex.js');
  }

  function buildMathPop() {
    const el = document.createElement('div');
    el.className = 'ed-mathpop';
    el.setAttribute('role', 'group');
    el.setAttribute('aria-label', '公式');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'ed-mathpop-input';
    input.setAttribute('aria-label', 'LaTeX');
    input.setAttribute('autocomplete', 'off');
    input.setAttribute('spellcheck', 'false');
    const err = document.createElement('div');
    err.className = 'ed-math-err';
    err.setAttribute('role', 'status');
    const hint = document.createElement('small');
    hint.className = 'ed-math-hint';
    hint.textContent = 'Enter / Esc / 點外面：完成';
    el.appendChild(input);
    el.appendChild(err);
    el.appendChild(hint);
    // A press inside never takes the focus off the field.
    el.addEventListener('mousedown', (e) => { if (e.target !== input) e.preventDefault(); });
    input.addEventListener('input', () => applyMathInput());
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMathPop({ restore: true });
      }
    });
    input.addEventListener('focusout', (e) => {
      const st = mathPopState;
      if (!st || st.input !== input) return;
      const to = e.relatedTarget;
      if (to && st.el.contains(to)) return;
      if (to && to.matches('input, textarea') && !contentEl.contains(to)) { if (mathPopHeld()) return; } // the find bar: its keys are its own
      if (mathPopHeld()) { setTimeout(() => { if (mathPopHeld()) mathPopState.input.focus(); }, 0); return; }
      // Back into the chip's own surface (a press in the same paragraph):
      // the field closes, the burst stays open, the press puts the caret.
      if (to && st.surface.contains(to)) { closeMathPop({ restore: false }); return; }
      // Anywhere else: the field closes and the burst it held open ends the
      // way leaving the surface always does.
      closeMathPop({ restore: false });
      leaveBurst(() => caretAfterFormula(st.surface, st.chip));
    });
    return el;
  }

  async function openMathChip(chip, still) {
    closeMathPop({ restore: false });
    if (mathPopState) return;
    closeLinkField({ restore: false });
    let surface = chip.closest('.ed-wys-armed, .ed-wys-cell');
    // Another session open elsewhere resolves first; its render may replace
    // this block, so the chip is found again by its block and its index.
    if (pageState.activeEditor || (pageState.currentBurst && !(pageState.currentBurst.editEl === surface || pageState.currentBurst.editEl.contains(surface)))) {
      const blockEl = chip.closest('.ed-block');
      const id = blockEl ? blockEl.getAttribute('data-block-id') : null;
      const idx = blockEl ? Array.prototype.indexOf.call(blockEl.querySelectorAll('.ed-math[data-md2doc-math]'), chip) : -1;
      const ok = await switchAwayFrom();
      if (!ok) return;
      if (!chip.isConnected) {
        const again = id === null ? null : document.querySelector('.ed-block[data-block-id="' + id + '"]');
        chip = again && idx >= 0 ? again.querySelectorAll('.ed-math[data-md2doc-math]')[idx] : null;
        if (!chip || !mathChipAt(chip)) return;
        surface = chip.closest('.ed-wys-armed, .ed-wys-cell');
      }
    }
    try {
      await ensureKatexEngine();
    } catch (e) {
      showNotice('無法載入公式引擎');
      return;
    }
    // Leaving the text that still has the focus ends its burst first: done by the
    // focus() below, that kept this surface's own burst from opening, and a save
    // with the field open wrote nothing of the formula.
    const at = document.activeElement;
    if (at && at !== document.body && !surface.contains(at)) at.blur();
    await settleCommits();
    if (!chip.isConnected || !still()) return;
    if (mathPopState) { mathPopState.input.focus({ preventScroll: true }); return; } // pressed twice
    // The caret goes right after the chip, in a burst of its own surface.
    if (document.activeElement !== surface && !surface.contains(document.activeElement)) {
      surface.focus({ preventScroll: true });
    }
    const r = document.createRange();
    r.setStartAfter(chip);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    ensureBurst(surface);
    hideSelToolbar();
    const raw = chip.getAttribute('data-md2doc-math');
    const parts = mathRawParts(raw);
    const el = buildMathPop();
    const input = el.querySelector('input');
    input.value = parts.tex;
    document.body.appendChild(el);
    mathPopState = {
      el, input, err: el.querySelector('.ed-math-err'), chip, surface,
      delim: parts.delim, display: !!chip.querySelector('.katex-display'), tex0: parts.tex, changed: false,
      raw0: raw, html0: chip.innerHTML,
    };
    chip.setAttribute('data-ed-open', '');
    positionMathPop();
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function positionMathPop() {
    const st = mathPopState;
    if (!st) return;
    if (!st.chip.isConnected) { closeMathPop({ restore: false }); return; }
    const c = st.chip.getBoundingClientRect();
    const w = st.el.getBoundingClientRect().width;
    const h = st.el.getBoundingClientRect().height;
    const margin = 4;
    let top = c.bottom + 6;
    if (top + h > window.innerHeight - margin && c.top - 6 - h >= toolbarTopInset()) top = c.top - 6 - h;
    st.el.style.top = Math.round(top) + 'px';
    st.el.style.left = Math.round(Math.max(margin, Math.min(c.left, window.innerWidth - w - margin))) + 'px';
  }
  // A scroll carries the field along with its chip; it closes once the chip
  // has left the viewport (the caret goes back after the chip, no scroll).
  function followMathPop() {
    const st = mathPopState;
    if (!st) return;
    const c = st.chip.isConnected ? st.chip.getBoundingClientRect() : null;
    if (!c || c.bottom <= toolbarTopInset() || c.top >= window.innerHeight) { closeMathPop({ restore: true }); return; }
    positionMathPop();
  }

  // Redraws the chip from the field. A LaTeX that does not parse leaves the
  // last good drawing and says why; an empty field draws nothing yet (closing
  // on it removes the formula).
  // The change must be inside a burst whose baseline is the chip as it was.
  // When none holds the surface (another edit's render won the race), the
  // chip goes back, a burst opens on it, and the change is made again.
  function burstForFormula(st) {
    const burst = pageState.currentBurst;
    if (burst && (burst.editEl === st.surface || burst.editEl.contains(st.surface))) return;
    const raw = st.chip.getAttribute('data-md2doc-math');
    const html = st.chip.innerHTML;
    st.chip.setAttribute('data-md2doc-math', st.raw0);
    st.chip.innerHTML = st.html0;
    if (st.surface.classList.contains('ed-wys-cell')) startTableBurst(st.surface);
    else startBurst(st.surface);
    snapBurstIfActive(st.surface, 'mark-pre');
    st.chip.setAttribute('data-md2doc-math', raw);
    st.chip.innerHTML = html;
  }
  function applyMathInput() {
    const st = mathPopState;
    if (!st) return;
    if (!st.chip.isConnected) { closeMathPop({ restore: false }); return; }
    const tex = st.input.value;
    const raw = st.delim + tex + st.delim;
    st.held = tex.trim() !== '' && raw !== st.raw0 && !keepMd.readsAsFormula(raw);
    setDirty();
    if (tex.trim() === '') { st.err.textContent = ''; return; }
    const out = katexMarkup(tex, st.display);
    const error = mathError(tex, st.display, st.held);
    st.err.textContent = error ? 'LaTeX 有誤：' + error : '';
    st.bad = !!error;
    if (!st.held && raw !== st.chip.getAttribute('data-md2doc-math')) {
      burstForFormula(st); // a save reads it with the field still open
      if (!st.changed) { snapBurstIfActive(st.surface, 'mark-pre'); st.changed = true; }
      st.chip.setAttribute('data-md2doc-math', raw);
    }
    if (error) return;
    st.chip.innerHTML = out.html;
    positionMathPop();
  }

  // Takes the field down. `restore` (Enter, Esc) puts the focus back on the
  // surface with the caret right after the chip, so typing goes on there.
  function closeMathPop(opts) {
    const st = mathPopState;
    if (!st) return;
    if (mathPopHeld()) { st.input.focus({ preventScroll: true }); return; }
    mathPopState = null;
    if (st.el.parentNode) st.el.parentNode.removeChild(st.el);
    const chip = st.chip;
    if (!chip.isConnected) return;
    chip.removeAttribute('data-ed-open');
    if (st.bad) chip.innerHTML = window.katex.renderToString(st.input.value, { throwOnError: false, displayMode: st.display, strict: 'ignore' });
    if (st.changed || st.input.value.trim() === '') burstForFormula(st);
    let after = null;
    if (st.input.value.trim() === '') {
      if (!st.changed) snapBurstIfActive(st.surface, 'mark-pre');
      after = chip.previousSibling ? { node: chip.previousSibling, end: true } : { node: chip.parentNode, start: true };
      chip.parentNode.removeChild(chip);
      st.changed = true;
    }
    if (st.changed) snapBurstIfActive(st.surface, 'mark');
    if (opts && opts.restore) caretAfterFormula(st.surface, chip.isConnected ? chip : after && after.end ? after.node : null);
  }
  function caretAfterFormula(surface, node) {
    if (!surface.isConnected) return;
    surface.focus({ preventScroll: true });
    const r = document.createRange();
    if (node && node.isConnected) r.setStartAfter(node); else r.setStart(surface, 0);
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    ensureBurst(surface);
  }

  document.addEventListener('mousedown', (e) => {
    const field = mathFieldHeld();
    if (field && e.target !== field) e.preventDefault(); // the caret stays in it
    const chip = e.button === 0 ? mathChipAt(e.target) : null;
    if (!chip) return;
    e.preventDefault();
    e.stopPropagation();
    if (mathPopState && mathPopState.chip === chip) return;
    typeAhead((still) => openMathChip(chip, still)).catch(showUnexpectedFailure);
  }, true);
  document.addEventListener('click', (e) => {
    if (!mathChipAt(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  return {
    isMathBlock, mathEditHasUncommittedText, editMathInPlace, mathPopHeld, mathFieldHeld,
    followMathPop,
    get mathEditState() { return mathEditState; },
    get mathPopState() { return mathPopState; },
  };
}

return { create };

});
