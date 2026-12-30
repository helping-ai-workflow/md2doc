'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageDrafts` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageDrafts = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Unsaved work that survives a crash: the page half. The server half is
// lib/editor/draft-store.js; the design is in docs/claude/drafts.md.
//
//   textNow()   what the file would hold if everything on the page were committed
//               now, the open block's typing included. A pure read: it runs the
//               editor's own commit functions with an undo stack that keeps nothing.
//   the rest    when to write that down: shortly after the last change, and every
//               MAX_MS while typing goes on.
//
// Only restore() changes the page. The bar that offers a draft is ./draft-bar.js.
//
// State read: lines, blocks, mtimeMs, currentBurst, activeEditor, pendingStructure, rendersInFlight.
// State written: nothing.
// Gives: touch, flush, leaving, saving, saved, overwrites, start, restore, discard, look, offers, textNow, status.
function create(page) {
  const {
    pageState, ED, EOL, stack, mdPane, imageTools, mathEdit, frontMatter, commitsSettled, sameBurstHtml, burstBaselineHtml,
    rowFitsBetween, previousBlockEl, nextBlockEl, switchAwayFrom, commitMdText, inlineMd, tableMd,
    extractBlockSource, commitEdit, commitRangeEdit, commitRangeRemoval, commitInsertionAt, keepMd,
    commitBlockToRows, listParaRemovalIn, settleEngineWeightSpans, burstCommitText, typedAsWritten, burstDirtyWatcher, transientCommitMd,
    transientAnchorEl, planTransientAsListPara, isListParaEl, blockOwnsNoLine, blockRecOf, closestLiBlock,
    listRunOf, runRangeOfBlocks, serializeListEls, bystanderCarryOver, sharedMarkerLinesBefore,
  } = page;
  const fmEdit = window.md2docFrontMatterEdit;

  const IDLE_MS = 800;
  const MAX_MS = 3000;
  // A commit under way has its text in `lines` and not yet on the screen, so
  // what is typed meanwhile cannot be placed. Look again this often; a render
  // still out after BUSY_MAX_MS does not hold the draft up any longer.
  const BUSY_MS = 200;
  const BUSY_MAX_MS = 2000;
  // After a failed write (disk full, server gone): no hurry, and no notice.
  const RETRY_MS = [5000, 15000, 60000];
  // An `inUse` offer is asked about again: at a reload the old page's
  // connection may still be closing, and after a power cut the lease of a
  // process that no longer exists takes this long to go stale.
  const RECHECK_MS = [3000, 50000];
  // What a browser still sends for a page that is going away.
  const KEEPALIVE_BYTES = 60 * 1024;

  const NO_STACK = { push() {} };
  const STALE = {};
  const linesOf = (text) => String(text).split(/\r\n|\r|\n/);

  // ── what it reads of the page ──

  function readState() {
    const currentBurst = pageState.currentBurst, activeEditor = pageState.activeEditor;
    const mathEditState = mathEdit.mathEditState, fmNewState = frontMatter.fmNewState;
    const { imgTbAlt, imgTbInput } = imageTools;
    return {
      lines: pageState.lines, blocks: pageState.blocks, mtimeMs: pageState.mtimeMs,
      burst: currentBurst, editor: activeEditor, pending: pageState.pendingStructure,
      busy: pageState.rendersInFlight > 0 || !commitsSettled(),
      paneText: mdPane && mdPane.isOn() ? mdPane.text() : null,
      // What the field holds, when it is not a formula yet: the page only
      // commits the last one that was.
      mathText: mathEditState && activeEditor === mathEditState.editor && mathEditState.ta.value !== mathEditState.good
        ? [mathEditState.parsed.open, mathEditState.ta.value, mathEditState.parsed.close].join('\n') : null,
      fmNew: fmNewState && { card: fmNewState.card, name: frontMatter.fmFieldText(fmNewState.name), value: frontMatter.fmFieldText(fmNewState.value) },
      imageText: imgTbAlt && !imgTbInput.hidden && imgTbInput.value !== imgTbAlt.original ? { source: imgTbAlt.identity.source,
        patch: imgTbAlt.field === 'title' ? { title: imgTbInput.value } : { alt: imgTbInput.value } } : null,
    };
  }
  // (A held formula is an edit the page's own comparison does not count yet.)
  const heldFormula = () => { const p = mathEdit.mathPopState; return p && p.held && p.chip.isConnected ? p : null; };
  const burstIsEdited = (b) => (heldFormula() !== null && b.editEl.contains(heldFormula().chip)) || !sameBurstHtml(burstBaselineHtml(b.editEl), b.original);
  const rowFitsAt = (el) => rowFitsBetween(previousBlockEl(el), nextBlockEl(el));

  // ── what the page holds ──

  // A formula held in its field (it would not read back as one) is not in its
  // chip, which every serializer reads: the chip says it while the text is read.
  // The watcher of the surface is not told, or each read would ask for the next.
  function textNow() {
    const pop = heldFormula();
    if (pop === null) return readText();
    const was = pop.chip.getAttribute('data-md2doc-math');
    pop.chip.setAttribute('data-md2doc-math', pop.delim + pop.input.value + pop.delim);
    try { return readText(); } finally {
      pop.chip.setAttribute('data-md2doc-math', was);
      burstDirtyWatcher.takeRecords();
    }
  }
  function readText() {
    const s = readState();
    if (s.paneText !== null) return linesOf(s.paneText).join(EOL);
    if (s.busy) return s.lines.join(EOL);
    let st = { lines: s.lines, blocks: s.blocks, stack: NO_STACK };
    let burst = s.burst;
    if (s.pending) {
      const p = withPending(s, st);
      st = p.state;
      if (burst && p.covers(burst.editEl)) burst = null;
    }
    if (burst) st = burst.transient ? withTransient(s, st, burst) : withBurst(s, st, burst);
    if (s.editor) st = withEditor(s, st);
    if (s.fmNew) st = withNewField(s, st);
    if (s.imageText) st = withImageText(s, st);
    return st.lines.join(EOL);
  }
  function next(st, result) {
    return result && result.op ? { lines: result.lines, blocks: result.blocks, stack: NO_STACK } : st;
  }

  // A structure whose render failed (retryPendingStructure()): on the screen,
  // not in `lines`.
  function withPending(s, st) {
    const p = s.pending;
    const covers = (el) => (p.covers ? p.covers(el) : p.surfaces.indexOf(el) !== -1);
    const live = p.surfaces.every((x) => x.isConnected) &&
      st.lines.slice(p.range.startLine - 1, p.range.endLine).join('\n') === p.before;
    if (!live) return { state: st, covers: () => false };
    const w = p.serialize(p); // says itself whether its text carries the gap
    let to = p.range.endLine;
    if (p.typed) {
      const first = commitEdit(st, p.typed.blockId, p.typed.text);
      if (first.op) to += first.op.after.length - first.op.before.length;
      st = next(st, first);
    }
    return { covers, state: next(st, w.text === null
      ? commitRangeRemoval(st, p.range.startLine, to)
      : commitRangeEdit(st, p.range.startLine, to, w.text, { carriesGap: w.carriesGap === true })) };
  }

  // resolveBurst()'s write, for the block being typed in.
  function withBurst(s, st, burst) {
    if (!burstIsEdited(burst)) return st;
    const rec = st.blocks.find((b) => b.id === burst.blockId);
    if (!rec) return st;
    if (burst.blockType === 'li') return withListItem(st, burst, rec);
    const surface = burst.editEl;
    if (burst.blockType === 'paragraph' && !surface.querySelector('img') &&
        (surface.textContent === '' || inlineMd.surfaceIsEmptied(surface))) return withEmptied(st, burst, rec);
    if (rec.blank && !/\S/.test(surface.textContent) && !surface.querySelector('img')) return st;
    // The weight spans an engine's bold leaves are settled on a copy.
    let el = surface;
    if (surface.querySelector('span[style]')) { el = surface.cloneNode(true); settleEngineWeightSpans(el); }
    if (burst.blockType === 'table') {
      const t = tableMd.serializeTable(el, extractBlockSource(st.lines, rec), keepMd.linkDefs(st.lines));
      return t.unsupported.length ? st : next(st, commitEdit(st, rec.id, t.md));
    }
    const read = burst.blockType === 'blockquote' ? inlineMd.serializeQuoteBody(el) : inlineMd.serializeInline(el);
    if (read.unsupported.length) return st;
    return next(st, commitEdit(st, rec.id, typedAsWritten(rec.id, burstCommitText(burst, el))));
  }
  // removeEmptiedParagraph()'s write.
  function withEmptied(st, burst, rec) {
    if (rec.blank) return st;
    const kept = inlineMd.keptCommentsMd(burst.editEl);
    const inList = !!rec.listPara && !!burst.paraPrefix;
    if (kept) return next(st, commitEdit(st, rec.id, inList ? burst.paraPrefix + kept.split('\n').join('\n' + burst.paraPrefix) : kept));
    if (inList) return next(st, listParaRemovalIn(st, rec.id));
    if (st.blocks.length > 1 && rowFitsAt(burst.blockEl)) {
      const row = commitBlockToRows(st, rec.id, 1);
      if (row.op) return next(st, row);
    }
    return next(st, commitRangeRemoval(st, rec.startLine, rec.endLine));
  }
  // A list item: its whole run is written again, or, when the run holds
  // something the serializer cannot write back, the item's own lines only.
  function withListItem(st, burst, rec) {
    const item = closestLiBlock(burst.editEl);
    const run = item ? listRunOf(item) : [];
    const range = run.length ? runRangeOfBlocks(st, run) : null;
    if (!range) return st;
    const w = serializeListEls(run, { carryOver: bystanderCarryOver(run, item) });
    const id = String(burst.blockId);
    if (w.unsupportedByLi.some((u) => u.blockId === id)) return st;
    const looseWithNest = run.some((el) => blockOwnsNoLine(el)) && run.some((el) => el.getAttribute('data-list-loose') === '1');
    if (!w.unsupported.length && !looseWithNest) {
      return next(st, w.md === '' ? commitRangeRemoval(st, range.startLine, range.endLine)
        : commitRangeEdit(st, range.startLine, range.endLine, w.md));
    }
    const own = w.lineMeta.map((m, i) => (m.blockId === id ? i : -1)).filter((i) => i >= 0);
    if (!own.length) return st;
    const text = sharedMarkerLinesBefore(w.lineMeta, own[0], rec)
      .concat(w.md.split('\n').slice(own[0], own[own.length - 1] + 1)).join('\n');
    return next(st, text === '' ? commitRangeRemoval(st, rec.startLine, rec.endLine)
      : commitRangeEdit(st, rec.startLine, rec.endLine, text));
  }

  // A paragraph that is on the page only (no line of its own yet).
  function withTransient(s, st, burst) {
    const el = burst.blockEl;
    if (!el.isConnected || !/\S/.test(burst.editEl.textContent) && !burst.editEl.querySelector('img')) return st;
    const md = transientCommitMd(inlineMd.serializeInline(burst.editEl).md, inlineMd.escapeBlockStarts);
    if (md === '') return st;
    if (isListParaEl(el)) {
      const plan = planTransientAsListPara(el, md.split('\n'), st);
      return plan ? next(st, plan.result) : st;
    }
    const anchor = transientAnchorEl(el);
    if (anchor && blockOwnsNoLine(anchor)) return st;
    return next(st, commitInsertionAt(st, anchor ? Number(anchor.getAttribute('data-block-id')) : null, md.split('\n')));
  }

  // A raw box, an in-place code edit, a diagram's source, a formula, a 文件資訊
  // field, a caption: each states its lines and its text (snapshot()).
  function withEditor(s, st) {
    const ed = s.editor;
    const typed = s.mathText !== null;
    if (!typed && !ed.hasChanges()) return st;
    const snap = ed.snapshot && ed.snapshot();
    if (!snap || st.lines.slice(snap.startLine - 1, snap.endLine).join('\n') !== snap.source) return st;
    return over(st, snap.startLine, snap.endLine, typed ? s.mathText : snap.value);
  }
  function over(st, from, to, text) {
    const lines = st.lines.slice();
    lines.splice(from - 1, to - from + 1, ...String(text).split('\n'));
    return { lines, blocks: st.blocks, stack: NO_STACK };
  }
  function withNewField(s, st) {
    const rec = blockRecOf(s.fmNew.card);
    const key = s.fmNew.name.trim().replace(/[:#]/g, '').trim();
    if (!rec || !key || !fmEdit.KEY_LINE.test(key + ':')) return st;
    const parsed = fmEdit.fieldsOf(st.lines.slice(rec.startLine - 1, rec.endLine));
    if (!parsed) return st;
    const at = rec.startLine + parsed.close;
    return over(st, at, at - 1, fmEdit.fieldLine(key, s.fmNew.value.trim()));
  }
  function withImageText(s, st) {
    const at = st.blocks.filter((b) => extractBlockSource(st.lines, b) === s.imageText.source);
    if (at.length !== 1) return st;
    return over(st, at[0].startLine, at[0].endLine, inlineMd.rewriteImage(s.imageText.source, s.imageText.patch));
  }

  // ── when it is written ──

  let savedText = ED.lines.join(EOL);   // what the file holds
  let sentText = null;           // what the server's draft holds; null: none; STALE: not known, or not this
  // The drafts put on this page, in the order of the undo stack: { offer, op,
  // baseMtimeMs, holds, inFile }. `op` is the restore's step there. The newest
  // whose step still stands is what the page's text began as (standing()).
  const restores = [];
  let shown = null;              // the one standing when the offers were last told
  let saves = 0;
  let leftWith = null;           // the text the last leaving() sent
  let timer = null;
  let firstAt = 0;
  let lastAt = 0;
  let busySince = 0;
  let failures = 0;
  let seq = 0;
  let running = null;
  let again = false;
  let off = !ED.drafts;          // the server keeps none: nothing below does anything
  let found = [];
  let lastError = null;
  let readError = null;
  const cost = { runs: 0, writes: 0, lastMs: 0, maxMs: 0 };
  const now = () => performance.now();

  async function post(verb, body, opts) {
    const res = await fetch('/api/draft/' + verb, Object.assign({
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ fileId: ED.fileId, id: ED.drawioClientId }, body)),
    }, opts || {}));
    let answer = null;
    try { answer = await res.json(); } catch (e) { answer = null; }
    if (res.ok) return answer;
    const err = new Error((answer && (answer.code || answer.error)) || 'HTTP ' + res.status);
    err.status = res.status;
    throw err;
  }

  // Called for every change, by every key: it must cost nothing.
  function touch() {
    if (off) return;
    followRestore();
    lastAt = now();
    if (timer !== null) return;
    firstAt = lastAt;
    arm(IDLE_MS);
  }
  function arm(ms) { timer = setTimeout(tick, ms); }
  function runIn(ms) { timer = setTimeout(() => { timer = null; run(); }, ms); }
  function tick() {
    timer = null;
    const due = Math.min(lastAt + IDLE_MS, firstAt + MAX_MS) - now();
    if (due > 1) { arm(due); return; }
    run();
  }

  function read() {
    const t0 = now();
    let text;
    try { text = textNow(); } catch (e) {
      // Never worse than what the page has committed.
      readError = String((e && e.stack) || e);
      text = readState().lines.join(EOL);
    }
    cost.runs++;
    cost.lastMs = now() - t0;
    cost.maxMs = Math.max(cost.maxMs, cost.lastMs);
    return text;
  }

  // One write at a time, always of the newest text.
  function run() {
    if (off) return Promise.resolve();
    if (running) { again = true; return running; }
    if (readState().busy) {
      if (!busySince) busySince = now();
      if (now() - busySince < BUSY_MAX_MS) { if (timer === null) runIn(BUSY_MS); return Promise.resolve(); }
    }
    busySince = 0;
    running = write(read(), null).then(() => {
      failures = 0; lastError = null;
    }, (e) => {
      lastError = e && e.message;
      if (e && e.status === 404) { off = true; return; }
      if (timer !== null) clearTimeout(timer);
      runIn(RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
    }).then(() => {
      running = null;
      if (again) { again = false; if (timer === null) touch(); }
    });
    return running;
  }
  async function write(text, opts) {
    if (text === savedText) {
      if (sentText === null) return;
      const n = ++seq;
      sentText = STALE;
      await post('discard', { seq: n }, opts);
      if (n === seq) sentText = null;
      return;
    }
    if (text === sentText) return;
    const n = ++seq;
    sentText = STALE;   // until the answer: the server may have it already, or never get it
    // `from`: while this one is there the draft it began as is not offered too.
    await post('write', { seq: n, text, baseMtimeMs: baseOf(), from: takenId() || undefined }, opts);
    cost.writes++;
    if (n === seq) sentText = text;
  }
  function flush() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    return running ? running.then(run) : run();
  }
  // The page may be going away: no waiting for the write already out (the
  // server drops the older of two that arrive in the wrong order).
  function leaving() {
    if (off || (timer === null && !running)) return;
    const text = read();
    if (text === leftWith) return;
    leftWith = text;
    const small = text === savedText || text.length < KEEPALIVE_BYTES && new Blob([JSON.stringify(text)]).size < KEEPALIVE_BYTES;
    const forget = () => { if (leftWith === text) leftWith = null; };
    write(text, small ? { keepalive: true } : null).then(forget, forget);
  }

  // A save is about to leave: what it sends, against which state of the file,
  // and whether a restored draft is in it. The answer comes back to saved().
  function saving(text) {
    return { text, baseMtimeMs: baseOf(), restored: standing() };
  }
  // `sent` is in the file now.
  function saved(sent) {
    const moved = sent.text !== savedText;
    savedText = sent.text;
    if (moved) saves++;
    const { restored } = sent;
    if (restored && !restored.inFile) {
      restored.inFile = true;
      restored.holds = false;
      post('discard', { id: restored.offer.id, all: true }).catch(() => {});
    }
    // For every other one the file has moved on without it.
    if (moved) restores.forEach((x) => { if (!x.inFile) x.holds = true; });
    if (found.length && !off) look();
    if (sentText !== null) sentText = STALE;   // written before the save: gone, or on a new base
    firstAt = lastAt = now();
    run();
  }

  // ── a draft found when the file was opened ──
  // Nothing is drawn here: ./draft-bar.js reads offers() and listens for
  // `md2doc-draft-offer`.
  function announce() {
    window.dispatchEvent(new CustomEvent('md2doc-draft-offer', { detail: { offers: found.slice() } }));
  }
  async function look() {
    let listed;
    try { listed = (await post('list', {})).drafts; } catch (e) { if (e && e.status === 404) off = true; return []; }
    const before = JSON.stringify(found);
    found = listed.filter((o) => !o.inUse && o.id !== takenId());
    if (JSON.stringify(found) !== before) announce();
    return listed;
  }
  async function start() {
    if (off) return;
    for (let i = 0; ; i++) {
      const listed = await look();
      if (i >= RECHECK_MS.length || !listed.some((o) => o.inUse)) return;
      await new Promise((r) => setTimeout(r, RECHECK_MS[i]));
    }
  }
  function standing() {
    for (let i = restores.length - 1; i >= 0; i--) if (stack.has(restores[i].op)) return restores[i];
    return null;
  }
  // The draft whose text is on the page and not in the file yet.
  function takenId() {
    const x = standing();
    return x && !x.inFile ? x.offer.id : null;
  }
  // What the page's text is based on. A restored draft whose file has changed
  // since it began is based on the old one (a time put back: on none), so the
  // server refuses the save and the conflict card asks. Worked out each time
  // it is needed: an undo or a redo of a restore changes the answer at once.
  function baseOf() {
    const mtimeMs = pageState.mtimeMs;
    const x = standing();
    if (!x || !x.holds) return mtimeMs;
    return x.baseMtimeMs === mtimeMs ? -1 : x.baseMtimeMs;
  }
  // 仍要覆寫 on the conflict card.
  function overwrites() { const x = standing(); if (x) x.holds = false; }
  // A restore undone, or another draft restored over it: that draft is on
  // offer again. Redone: taken again.
  function followRestore() {
    const x = standing();
    if (x === shown) return;
    const was = shown;
    shown = x;
    const id = takenId();
    const back = was && !was.inFile && was.offer.id !== id ? was.offer : null;
    found = found.filter((o) => o.id !== id && !(back && o.id === back.id)).concat(back || []);
    announce();
    if (back) look();
  }
  // The draft's text becomes the page's: one undoable step, unsaved. The draft
  // itself stays on disk until that text is saved or the draft is discarded.
  async function restore(id) {
    const offer = found.find((o) => o.id === id);
    if (!offer) return false;
    const before = saves;
    let draft;
    try { draft = await post('read', { id }); } catch (e) {
      if (e && e.status === 404) { look(); return false; }
      throw e;
    }
    if (!(await switchAwayFrom())) return false;
    const top = stack.top();
    const drawn = commitMdText(linesOf(draft.text).join('\n'));
    if (stack.top() === top) {
      // The page says this already: no step, so nothing to undo or to hold.
      if (!(await drawn)) return false;
      found = found.filter((o) => o.id !== id);
      announce();
      return true;
    }
    // The text is in `lines` from here on, though not drawn yet: a save may
    // leave at any moment. The offer's own changedOnDisk is as old as the offer.
    const mine = { offer, op: stack.top(), baseMtimeMs: draft.baseMtimeMs, holds: draft.changedOnDisk || saves !== before, inFile: false };
    restores.push(mine);
    const ok = await drawn;
    followRestore();
    if (!ok && !stack.has(mine.op)) return false;
    await flush();
    return true;
  }
  async function discard(id) {
    await post('discard', { id, all: true });
    found = found.filter((o) => o.id !== id);
    announce();
  }

  if (!off) {
    window.addEventListener('input', touch, true);
    // Before the browser's own question about unsaved changes, so a document too
    // long for `keepalive` has the time the answer takes.
    window.addEventListener('beforeunload', leaving);
    window.addEventListener('pagehide', leaving);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') leaving(); });
  }

  const offers = () => found.slice();
  const status = () => ({ off, pending: timer !== null || running !== null, held: sentText !== null, failures, lastError, readError, cost: Object.assign({}, cost) });

  return {
    touch, flush, leaving, saving, saved, overwrites, start, restore, discard, look, offers, textNow, status,
  };
}

return { create };

});
