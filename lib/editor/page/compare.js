'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCompare` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCompare = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 比較版本 (docs/claude/compare.md). The marked document is a page of its own
// (lib/compare-page.js), shown in a frame over the edit page; this opens and
// closes it, and does what it asks for: another old version, 還原, 復原, 匯出.
// 還原 writes one change back as one undo step, and the page is compared again.
//
// Document: commit, lines, rollback, stack.
// State read: structuralKeyRun.
// State written: nothing.
// Gives: openCompare, rememberForReload, restoreAfterReload.
function create(page) {
  const {
    pageState, docState, ED, EOL, switchAwayFrom, settleCommits, commitsSettled, markBurstForSave, captureCaretForSave, restoreCaretForSave,
    reopenBurstAtFocus, showBanner, dismissBannerEl, showUnexpectedFailure, safeRerenderAll, editRangeOf, setDirty, undo, redo, saveViaToolbar,
    documentIsDirty, exportDocument, updateToolbar,
  } = page;
  const lineOps = window.md2docLineOps;
  const KEY = 'md2doc-compare:' + ED.fileId;

  // The open view: { host, frame, n, version, changes, versions, lines, depth, caret, x, y, off }.
  // `lines` is the text that is shown compared, `depth` how many undo steps there
  // were when it opened: only what was done in here is taken back from in here.
  let view = null;
  let queue = Promise.resolve(); // one thing at a time
  const frameApi = () => (view && view.frame && view.frame.contentWindow && view.frame.contentWindow.md2docCompare) || null;

  function post(url, body) {
    return fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ fileId: ED.fileId }, body)),
    }).then(async (res) => {
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { const e = new Error((data && (data.message || data.error)) || 'HTTP ' + res.status); e.gone = res.status === 404; throw e; }
      return data;
    });
  }

  // ── open and close ──
  function openCompare() { return ask(() => open({})); }
  async function open({ version, y }) {
    if (view) return;
    // What is on screen: an open edit is written into the text (never saved).
    while (pageState.structuralKeyRun) await pageState.structuralKeyRun;
    markBurstForSave();
    const caret = captureCaretForSave();
    const [x, top] = [window.scrollX, window.scrollY];
    const ok = await switchAwayFrom();
    if (!ok) { restoreCaretForSave(caret); reopenBurstAtFocus(); return; }
    await settleCommits();
    const host = document.createElement('div');
    host.className = 'ed-compare';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.setAttribute('aria-label', '比較版本');
    host.innerHTML = '<p class="ed-compare-wait" role="status">正在比較…</p>';
    host.tabIndex = -1;
    // The page under it: not to be tabbed to, clicked or scrolled. Banners stay.
    const off = Array.prototype.filter.call(document.body.children, (el) => !el.inert && !el.classList.contains('ed-conflict'));
    off.forEach((el) => { el.inert = true; });
    document.documentElement.setAttribute('data-ed-compare', '');
    document.body.appendChild(host);
    host.focus({ preventScroll: true });
    view = { host, frame: null, off, caret, x, y: top, depth: docState.stack.depth, lines: null };
    watch();
    if (!(await draw({ version, place: y === undefined ? null : { y }, first: true }))) close();
  }
  function close() {
    if (!view) return;
    const v = view;
    view = null;
    clearInterval(watching);
    v.host.remove();
    v.off.forEach((el) => { el.inert = false; });
    document.documentElement.removeAttribute('data-ed-compare');
    window.focus(); // it was in the frame: a caret put back takes the focus only here
    restoreCaretForSave(v.caret);
    reopenBurstAtFocus();
    window.scrollTo(v.x, v.y);
    updateToolbar();
  }

  // ── compare, and put the page in place of the one that is shown ──
  async function draw({ version, place, first, focus, picker }) {
    const v = view;
    const lines = docState.lines;
    let r;
    try {
      r = await post('/api/compare', { text: lines.join(EOL), version, theme: document.documentElement.getAttribute('data-md2doc-theme') });
    } catch (e) {
      // The version is gone (a picked file the server no longer has): the usual one.
      if (e.gone && version !== undefined && view === v) return draw({ place, first, focus, picker });
      if (view === v) failed('無法比較：' + String(e.message).split('\n')[0], () => (view ? draw({ version, place, focus }) : open({ version })));
      return false;
    }
    if (view !== v) return true;
    const frame = document.createElement('iframe');
    frame.title = '比較版本';
    frame.className = 'ed-compare-frame';
    frame.src = r.page;
    const old = v.frame;
    if (old) frame.style.visibility = 'hidden';
    const loaded = new Promise((done) => { v.ready = done; frame.addEventListener('load', () => setTimeout(done, 3000), { once: true }); });
    v.loading = frame;
    v.host.appendChild(frame);
    await loaded;
    if (view !== v) return true;
    v.frame = frame;
    v.loading = null;
    Object.assign(v, { n: r.n, version: r.version, changes: r.changes, versions: r.versions, lines });
    const api = frameApi();
    if (api) {
      api.versions(r.versions.map((o) => Object.assign({ on: o.id === r.version }, o)));
      api.canUndo(docState.stack.depth > v.depth);
      api.resume(place || null, !!focus);
    }
    frame.style.visibility = '';
    v.host.querySelectorAll('.ed-compare-wait').forEach((el) => el.remove());
    if (old) old.remove();
    frame.contentWindow.focus();
    if (api && (picker || r.version === null)) api.openPicker();
    return true;
  }
  function failed(message, again) {
    let el = null;
    el = showBanner(message, [{ label: '重試', onClick: () => { if (el) dismissBannerEl(el); ask(again); } }], null, 'error');
  }

  // The text can change under the view: 復原 on a notice of the edit page.
  let watching = 0;
  function watch() {
    watching = setInterval(() => {
      if (view && view.lines && view.lines !== docState.lines && !busy && commitsSettled()) ask(again);
    }, 400);
  }
  let busy = 0;
  function ask(run) {
    busy++;
    queue = queue.then(run).catch(showUnexpectedFailure).then(() => { busy--; });
    return queue;
  }
  function again() {
    const api = frameApi();
    return view && draw({ version: view.version === null ? undefined : view.version, place: api && api.place(), focus: true });
  }

  // ── one change back to what it was ──
  async function restore(id) {
    const v = view;
    const change = v && v.changes.find((c) => c.id === id);
    if (!change || !change.edit || v.lines !== docState.lines) return;
    const { start, end, lines } = change.edit;
    const result = docState.commit((st) => {
      const op = { startLine: start + 1, endLine: end, before: st.lines.slice(start, end), after: lines };
      st.stack.push(op);
      return { lines: lineOps.replaceLines(st.lines, op.startLine, op.endLine, op.after).lines, blocks: st.blocks, op };
    }, change.asIs);
    if (!(await safeRerenderAll(editRangeOf(result.op)))) { docState.rollback(result); setDirty(); return; }
    setDirty();
    await again();
    if (frameApi()) frameApi().note('已還原成舊版，按「復原」可以取消。');
  }
  async function step(which) {
    if (!view) return;
    await settleCommits();
    const depth = docState.stack.depth;
    if (which === undo ? depth <= view.depth : !docState.stack.redoTail().length) return;
    await which();
    if (docState.lines !== view.lines) await again();
  }
  async function save() {
    await saveViaToolbar();
    if (!documentIsDirty() && frameApi()) frameApi().note('已儲存');
  }
  async function pickFile(file) {
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes); } catch (e) { text = null; }
    if (text === null || text.indexOf('\u0000') !== -1) {
      if (frameApi()) frameApi().note('「' + file.name + '」不是 UTF-8 文字檔，無法比較。');
      return;
    }
    const { id } = await post('/api/compare/file', { name: String(file.name), text });
    await draw({ version: id });
  }
  async function exportView(format) {
    const api = frameApi();
    if (!api) return;
    api.note(format === 'pdf' ? '正在匯出 PDF…' : '正在匯出 HTML…', true);
    try {
      const name = String(ED.fileName || 'document.md').replace(/\.(md|markdown|mdown|mkd)$/i, '') + '（版本比較）.' + format;
      await exportDocument(format, { comparison: { n: view.n, name } });
    } finally { if (frameApi()) frameApi().note(''); }
  }

  const ASKED = {
    ready: () => { if (view && view.ready) view.ready(); },
    close: () => close(),
    restore: (id) => ask(() => restore(id)),
    undo: () => ask(() => step(undo)),
    redo: () => ask(() => step(redo)),
    save: () => ask(save),
    pick: (id) => ask(() => view && draw({ version: String(id) })),
    file: (file) => ask(() => view && pickFile(file)),
    export: (format) => ask(() => view && exportView(format === 'html' ? 'html' : 'pdf')),
  };
  window.addEventListener('message', (e) => {
    if (!view || e.origin !== location.origin || !e.data || typeof e.data.md2docCompare !== 'string') return;
    const from = [view.frame, view.loading].filter(Boolean).find((f) => f.contentWindow === e.source);
    if (!from || (e.data.md2docCompare === 'ready' ? from !== view.loading : from !== view.frame)) return;
    if (Object.prototype.hasOwnProperty.call(ASKED, e.data.md2docCompare)) ASKED[e.data.md2docCompare](e.data.value);
  });
  // With the keyboard on a banner over the view: its own keys, and Esc.
  window.addEventListener('keydown', (e) => {
    if (!view) return;
    const inBanner = e.target && e.target.closest && e.target.closest('.ed-conflict');
    if (inBanner && ['Tab', 'Enter', ' ', 'Shift', 'Escape'].includes(e.key)) return;
    e.stopImmediatePropagation();
    if (e.key === 'Tab') return;
    e.preventDefault();
    if (e.key === 'Escape') close();
  }, true);

  // ── a reload the page does by itself (the file changed on disk) ──
  function rememberForReload() {
    if (!view || !view.frame) return;
    const api = frameApi();
    try { sessionStorage.setItem(KEY, JSON.stringify({ version: view.version, y: api ? api.place().y : 0 })); } catch (e) { /* private mode */ }
  }
  function restoreAfterReload() {
    let v = null;
    try { v = JSON.parse(sessionStorage.getItem(KEY) || 'null'); sessionStorage.removeItem(KEY); } catch (e) { v = null; }
    if (v) ask(() => open({ version: v.version === null ? undefined : String(v.version), y: Number(v.y) || 0 }));
  }

  return {
    openCompare, rememberForReload, restoreAfterReload,
  };
}

return { create };

});
