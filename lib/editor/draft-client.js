'use strict';
// Unsaved work that survives a crash: the page half (window.md2docDraftClient).
// The server half is draft-store.js; the design is in docs/claude/drafts.md.
//
//   textNow(d)        what the file would hold if everything on the page were
//                     committed now, the open block's typing included. A pure
//                     read: it runs the editor's own commit functions with an
//                     undo stack that keeps nothing.
//   createSession(d)  when to write that down: shortly after the last change,
//                     and every MAX_MS while typing goes on.
//
// `d` is what client.js lends (its hook at the end of the file): the live
// state through d.state(), and the pure functions its own commits use. Nothing
// here writes `lines`, the undo stack or the page.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docDraftClient = factory();
})(typeof self !== 'undefined' ? self : this, function () {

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

// ── what the page holds ──

function textNow(d) {
  const s = d.state();
  if (s.paneText !== null) return linesOf(s.paneText).join(d.eol);
  if (s.busy) return s.lines.join(d.eol);
  let st = { lines: s.lines, blocks: s.blocks, stack: NO_STACK };
  let burst = s.burst;
  if (s.pending) {
    const p = withPending(d, s, st);
    st = p.state;
    if (burst && p.covers(burst.editEl)) burst = null;
  }
  if (burst) st = burst.transient ? withTransient(d, s, st, burst) : withBurst(d, s, st, burst);
  if (s.editor) st = withEditor(s, st);
  if (s.fmNew) st = withNewField(d, s, st);
  if (s.imageText) st = withImageText(d, s, st);
  return st.lines.join(d.eol);
}
function next(st, result) {
  return result && result.op ? { lines: result.lines, blocks: result.blocks, stack: NO_STACK } : st;
}

// A structure whose render failed (retryPendingStructure()): on the screen,
// not in `lines`.
function withPending(d, s, st) {
  const p = s.pending;
  const covers = (el) => (p.covers ? p.covers(el) : p.surfaces.indexOf(el) !== -1);
  const live = p.surfaces.every((x) => x.isConnected) &&
    st.lines.slice(p.range.startLine - 1, p.range.endLine).join('\n') === p.before;
  if (!live) return { state: st, covers: () => false };
  const w = p.serialize(p);
  let to = p.range.endLine;
  if (p.typed) {
    const first = d.commitEdit(st, p.typed.blockId, p.typed.text);
    if (first.op) to += first.op.after.length - first.op.before.length;
    st = next(st, first);
  }
  return { covers, state: next(st, w.text === null
    ? d.commitRangeRemoval(st, p.range.startLine, to)
    : d.commitRangeEdit(st, p.range.startLine, to, w.text, { carriesGap: w.carriesGap === true })) };
}

// resolveBurst()'s write, for the block being typed in.
function withBurst(d, s, st, burst) {
  if (!d.burstIsEdited(burst)) return st;
  const rec = st.blocks.find((b) => b.id === burst.blockId);
  if (!rec) return st;
  if (burst.blockType === 'li') return withListItem(d, st, burst, rec);
  const surface = burst.editEl;
  if (burst.blockType === 'paragraph' && !surface.querySelector('img') &&
      (surface.textContent === '' || d.inlineMd.surfaceIsEmptied(surface))) return withEmptied(d, st, burst, rec);
  if (rec.blank && !/\S/.test(surface.textContent) && !surface.querySelector('img')) return st;
  // The weight spans an engine's bold leaves are settled on a copy.
  let el = surface;
  if (surface.querySelector('span[style]')) { el = surface.cloneNode(true); d.settleEngineWeightSpans(el); }
  if (burst.blockType === 'table') {
    const t = d.tableMd.serializeTable(el, d.extractBlockSource(st.lines, rec));
    return t.unsupported.length ? st : next(st, d.commitEdit(st, rec.id, t.md));
  }
  const read = burst.blockType === 'blockquote' ? d.inlineMd.serializeQuoteBody(el) : d.inlineMd.serializeInline(el);
  if (read.unsupported.length) return st;
  return next(st, d.commitEdit(st, rec.id, d.burstCommitText(burst, el)));
}
// removeEmptiedParagraph()'s write.
function withEmptied(d, st, burst, rec) {
  if (rec.blank) return st;
  const kept = d.inlineMd.keptCommentsMd(burst.editEl);
  const inList = !!rec.listPara && !!burst.paraPrefix;
  if (kept) return next(st, d.commitEdit(st, rec.id, inList ? burst.paraPrefix + kept.split('\n').join('\n' + burst.paraPrefix) : kept));
  if (inList) return next(st, d.listParaRemovalIn(st, rec.id));
  if (st.blocks.length > 1 && d.rowFitsAt(burst.blockEl)) {
    const row = d.commitBlockToRows(st, rec.id, 1);
    if (row.op) return next(st, row);
  }
  return next(st, d.commitRangeRemoval(st, rec.startLine, rec.endLine));
}
// A list item: its whole run is written again, or, when the run holds
// something the serializer cannot write back, the item's own lines only.
function withListItem(d, st, burst, rec) {
  const item = d.closestLiBlock(burst.editEl);
  const run = item ? d.listRunOf(item) : [];
  const range = run.length ? d.runRangeOfBlocks(st, run) : null;
  if (!range) return st;
  const w = d.serializeListEls(run, { carryOver: d.bystanderCarryOver(run, item) });
  const id = String(burst.blockId);
  if (w.unsupportedByLi.some((u) => u.blockId === id)) return st;
  const looseWithNest = run.some((el) => d.blockOwnsNoLine(el)) && run.some((el) => el.getAttribute('data-list-loose') === '1');
  if (!w.unsupported.length && !looseWithNest) {
    return next(st, w.md === '' ? d.commitRangeRemoval(st, range.startLine, range.endLine)
      : d.commitRangeEdit(st, range.startLine, range.endLine, w.md));
  }
  const own = w.lineMeta.map((m, i) => (m.blockId === id ? i : -1)).filter((i) => i >= 0);
  if (!own.length) return st;
  const text = d.sharedMarkerLinesBefore(w.lineMeta, own[0], rec)
    .concat(w.md.split('\n').slice(own[0], own[own.length - 1] + 1)).join('\n');
  return next(st, text === '' ? d.commitRangeRemoval(st, rec.startLine, rec.endLine)
    : d.commitRangeEdit(st, rec.startLine, rec.endLine, text));
}

// A paragraph that is on the page only (no line of its own yet).
function withTransient(d, s, st, burst) {
  const el = burst.blockEl;
  if (!el.isConnected || !/\S/.test(burst.editEl.textContent) && !burst.editEl.querySelector('img')) return st;
  const md = d.transientCommitMd(d.inlineMd.serializeInline(burst.editEl).md, d.inlineMd.escapeBlockStarts);
  if (md === '') return st;
  if (d.isListParaEl(el)) {
    const plan = d.planTransientAsListPara(el, md.split('\n'), st);
    return plan ? next(st, plan.result) : st;
  }
  const anchor = d.transientAnchorEl(el);
  if (anchor && d.blockOwnsNoLine(anchor)) return st;
  return next(st, d.commitInsertionAt(st, anchor ? Number(anchor.getAttribute('data-block-id')) : null, md.split('\n')));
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
function withNewField(d, s, st) {
  const rec = d.blockRecOf(s.fmNew.card);
  const key = s.fmNew.name.trim().replace(/[:#]/g, '').trim();
  if (!rec || !key || !d.fmEdit.KEY_LINE.test(key + ':')) return st;
  const parsed = d.fmEdit.fieldsOf(st.lines.slice(rec.startLine - 1, rec.endLine));
  if (!parsed) return st;
  const at = rec.startLine + parsed.close;
  return over(st, at, at - 1, d.fmEdit.fieldLine(key, s.fmNew.value.trim()));
}
function withImageText(d, s, st) {
  const at = st.blocks.filter((b) => d.extractBlockSource(st.lines, b) === s.imageText.source);
  if (at.length !== 1) return st;
  return over(st, at[0].startLine, at[0].endLine, d.inlineMd.rewriteImage(s.imageText.source, s.imageText.patch));
}

// ── when it is written ──

function createSession(d) {
  const w = d.window;
  let savedText = d.savedText;   // what the file holds
  let sentText = null;           // what the server's draft holds; null: none; STALE: not this
  let replaces = null;           // the id of the draft whose text this page took over
  let leftWith = null;           // the text the last leaving() sent
  let timer = null;
  let firstAt = 0;
  let lastAt = 0;
  let busySince = 0;
  let failures = 0;
  let seq = 0;
  let running = null;
  let again = false;
  let off = false;
  let offers = [];
  let lastError = null;
  let readError = null;
  const cost = { runs: 0, writes: 0, lastMs: 0, maxMs: 0 };
  const now = () => w.performance.now();

  async function post(verb, body, opts) {
    const res = await w.fetch('/api/draft/' + verb, Object.assign({
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ fileId: d.fileId, id: d.draftId }, body)),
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
    lastAt = now();
    if (timer !== null) return;
    firstAt = lastAt;
    arm(IDLE_MS);
  }
  function arm(ms) { timer = w.setTimeout(tick, ms); }
  function runIn(ms) { timer = w.setTimeout(() => { timer = null; run(); }, ms); }
  function tick() {
    timer = null;
    const due = Math.min(lastAt + IDLE_MS, firstAt + MAX_MS) - now();
    if (due > 1) { arm(due); return; }
    run();
  }

  function read() {
    const t0 = now();
    let text;
    try { text = textNow(d); } catch (e) {
      // Never worse than what the page has committed.
      readError = String((e && e.stack) || e);
      text = d.state().lines.join(d.eol);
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
    if (d.state().busy) {
      if (!busySince) busySince = now();
      if (now() - busySince < BUSY_MAX_MS) { if (timer === null) runIn(BUSY_MS); return Promise.resolve(); }
    }
    busySince = 0;
    running = write(read(), null).then(() => {
      failures = 0; lastError = null;
    }, (e) => {
      lastError = e && e.message;
      if (e && e.status === 404) { off = true; return; }
      if (timer !== null) w.clearTimeout(timer);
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
      await post('discard', { seq: n }, opts);
      if (n === seq) sentText = null;
      return;
    }
    if (text === sentText) return;
    const n = ++seq;
    await post('write', { seq: n, text, baseMtimeMs: d.state().mtimeMs }, opts);
    cost.writes++;
    if (n === seq) sentText = text;
    if (replaces !== null) {
      // Only now is the old draft's text safe in this page's own.
      const id = replaces;
      replaces = null;
      await post('discard', { id }).catch(() => {});
    }
  }
  function flush() {
    if (timer !== null) { w.clearTimeout(timer); timer = null; }
    return running ? running.then(run) : run();
  }
  // The page may be going away: no waiting for the write already out (the
  // server drops the older of two that arrive in the wrong order).
  function leaving() {
    if (off || (timer === null && !running)) return;
    const text = read();
    if (text === leftWith) return;
    leftWith = text;
    const small = text === savedText || text.length < KEEPALIVE_BYTES && new w.Blob([JSON.stringify(text)]).size < KEEPALIVE_BYTES;
    const forget = () => { if (leftWith === text) leftWith = null; };
    write(text, small ? { keepalive: true } : null).then(forget, forget);
  }

  // The bytes `text` are in the file now.
  function saved(text) {
    savedText = text;
    replaces = null;
    if (sentText !== null) sentText = STALE;   // written before the save: gone, or on a new base
    firstAt = lastAt = now();
    run();
  }

  // ── a draft found when the file was opened ──
  // Nothing is drawn here. The page's notice (pending the owner's preview)
  // reads offers() and listens for `md2doc-draft-offer`.
  function announce() {
    w.dispatchEvent(new w.CustomEvent('md2doc-draft-offer', { detail: { offers: offers.slice() } }));
  }
  async function look() {
    let found;
    try { found = (await post('list', {})).drafts; } catch (e) { if (e && e.status === 404) off = true; return []; }
    const before = JSON.stringify(offers);
    offers = found.filter((o) => !o.inUse && o.id !== replaces);
    if (JSON.stringify(offers) !== before) announce();
    return found;
  }
  async function start() {
    for (let i = 0; ; i++) {
      const found = await look();
      if (i >= RECHECK_MS.length || !found.some((o) => o.inUse)) return;
      await new Promise((r) => w.setTimeout(r, RECHECK_MS[i]));
    }
  }
  // The draft's text becomes the page's: one undoable step, unsaved. When the
  // file has changed since the draft began, the next save is a conflict
  // (d.holdBase()), so the newer file is never overwritten unasked.
  async function restore(id) {
    const offer = offers.find((o) => o.id === id);
    if (!offer) return false;
    const draft = await post('read', { id });
    if (!(await d.applyText(linesOf(draft.text)))) return false;
    if (offer.changedOnDisk) d.holdBase(draft.baseMtimeMs);
    replaces = id;
    offers = offers.filter((o) => o.id !== id);
    announce();
    await flush();
    return true;
  }
  async function discard(id) {
    await post('discard', { id });
    offers = offers.filter((o) => o.id !== id);
    announce();
  }

  w.addEventListener('input', touch, true);
  // Before the browser's own question about unsaved changes, so a document too
  // long for `keepalive` has the time the answer takes.
  w.addEventListener('beforeunload', leaving);
  w.addEventListener('pagehide', leaving);
  w.document.addEventListener('visibilitychange', () => { if (w.document.visibilityState === 'hidden') leaving(); });

  return {
    touch, flush, leaving, saved, start, restore, discard,
    offers: () => offers.slice(),
    textNow: () => textNow(d),
    status: () => ({ off, pending: timer !== null || running !== null, held: sentText !== null, failures, lastError, readError, cost: Object.assign({}, cost) }),
  };
}

return { textNow, createSession, IDLE_MS, MAX_MS };
});
