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

  // The open view: { host, frame, n, version, changes, versions, lines, depth, caret, field, x, y, off, settled, left }.
  // `lines` is the text that is shown compared, `depth` how many undo steps there
  // were when it opened: only what was done in here is taken back from in here.
  // It is there from the press on (the keyboard is the view's from then), `settled`
  // once the open edit is written; closed before that, it is `left`: gone at once,
  // and what was being written finishes without it.
  let view = null;
  let queue = Promise.resolve(); // one thing at a time
  const stillBlank = (frame) => { try { return frame.contentWindow.location.href === 'about:blank'; } catch (e) { return false; } };
  const apiOf = (frame) => { try { return frame.contentWindow.md2docCompare || null; } catch (e) { return null; } }; // an error page is of another origin
  const frameApi = () => (view && view.frame ? apiOf(view.frame) : null);
  const asking = () => document.querySelector('.ed-update-leave'); // the one thing that lies over the view
  const CLOSE = '<button type="button" class="ed-compare-close" aria-label="離開比較" title="離開比較（Esc）"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg></button>';

  function post(url, body) {
    return fetch(url, {
      signal: view ? view.stop.signal : undefined,
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(Object.assign({ fileId: ED.fileId }, body)),
    }).then(async (res) => {
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) { const e = new Error((data && (data.message || data.error)) || 'HTTP ' + res.status); e.gone = res.status === 404; e.unreadable = res.status === 415; throw e; }
      return data;
    });
  }

  // ── open and close ──
  function openCompare() { return openView({}); }
  function openView({ version, y }) {
    if (view) return queue;
    const host = document.createElement('div');
    host.className = 'ed-compare';
    host.setAttribute('role', 'dialog');
    host.setAttribute('aria-modal', 'true');
    host.setAttribute('aria-label', '比較版本');
    host.innerHTML = '<p class="ed-compare-wait" role="status">正在比較…</p>' + CLOSE;
    host.tabIndex = -1;
    host.querySelector('.ed-compare-close').addEventListener('click', () => close());
    // The caret stays where it is until the open edit is written: a press here does not take it.
    host.addEventListener('mousedown', (e) => e.preventDefault());
    const v = { host, frame: null, off: [], caret: null, field: fieldPlace(), x: window.scrollX, y: window.scrollY, lines: null, settled: false, left: false, stop: new AbortController() };
    view = v;
    document.body.appendChild(host);
    return ask(() => open(v, version, y));
  }
  async function open(v, version, y) {
    // What is on screen: an open edit is written into the text (never saved).
    while (pageState.structuralKeyRun) await pageState.structuralKeyRun;
    markBurstForSave();
    v.caret = captureCaretForSave();
    const ok = await switchAwayFrom();
    if (ok) await settleCommits();
    v.settled = true;
    if (v.left) {
      // The page had the keyboard meanwhile: the caret goes back only where nothing took it.
      if (!view && document.activeElement === document.body) { if (v.field) putFieldBack(v.field); else restoreCaretForSave(v.caret); reopenBurstAtFocus(); }
      return;
    }
    if (!ok) { close(); return; }
    // The page under it: not to be tabbed to, clicked or scrolled. Banners stay.
    v.off = Array.prototype.filter.call(document.body.children, (el) => el !== v.host && !el.inert && !el.classList.contains('ed-conflict') && el !== asking());
    v.off.forEach((el) => { el.inert = true; });
    document.documentElement.setAttribute('data-ed-compare', '');
    v.host.focus({ preventScroll: true });
    v.depth = docState.stack.depth;
    watch();
    if (!(await draw({ version, place: y === undefined ? null : { y } })) && view === v) close();
  }
  function close() {
    if (!view) return;
    const v = view;
    view = null;
    if (!v.settled) { v.left = true; v.host.remove(); return; }
    clearInterval(watching);
    v.stop.abort();
    if (v.ready) v.ready();
    v.host.remove();
    v.off.forEach((el) => { el.inert = false; });
    document.documentElement.removeAttribute('data-ed-compare');
    window.focus(); // it was in the frame: a caret put back takes the focus only here
    if (v.field) putFieldBack(v.field); else restoreCaretForSave(v.caret);
    reopenBurstAtFocus();
    window.scrollTo(v.x, v.y);
    updateToolbar();
  }

  // A box that had the keyboard (the Markdown source, the search): what was picked in
  // it and how far it was scrolled. What 還原 wrote into it meanwhile moves the places after it.
  function fieldPlace() {
    const el = document.activeElement;
    if (!el || !/^(TEXTAREA|INPUT)$/.test(el.tagName) || el.closest('.ed-block')) return null;
    const pane = el.closest('.ed-md-pane') || el;
    return { el, pane, top: pane.scrollTop, text: el.value, from: el.selectionStart, to: el.selectionEnd, dir: el.selectionDirection };
  }
  function putFieldBack(f) {
    if (!f.el.isConnected) return;
    const now = f.el.value;
    const most = Math.min(now.length, f.text.length);
    let head = 0;
    while (head < most && now[head] === f.text[head]) head++;
    let tail = 0;
    while (tail < most - head && now[now.length - 1 - tail] === f.text[f.text.length - 1 - tail]) tail++;
    const at = (i) => (i <= head ? i : i >= f.text.length - tail ? i + now.length - f.text.length : now.length - tail);
    f.el.focus({ preventScroll: true });
    if (f.from !== null) f.el.setSelectionRange(at(f.from), at(f.to), f.dir || 'none');
    f.pane.scrollTop = f.top;
  }

  // ── compare, and put the page in place of the one that is shown ──
  // True when the comparison is on screen. A failure is said once, with 重試, and
  // leaves what was shown before. `done`: what was already carried out before it.
  async function draw({ version, place, focus, done }) {
    const v = view;
    const lines = docState.lines;
    const again = () => (view ? ask(() => view && draw({ version, place, focus })) : openView({ version }));
    let r;
    try {
      r = await post('/api/compare', { text: lines.join(EOL), version, theme: document.documentElement.getAttribute('data-md2doc-theme') });
    } catch (e) {
      if (view !== v) return true;
      // The version is gone (a picked file the server no longer has): the usual one.
      if ((e.gone || (e.unreadable && !v.frame)) && version !== undefined) return draw({ place, focus, done });
      if (e.unreadable) { frameApi().note(e.message); return false; }
      return failed(v, lines, String(e.message).split('\n')[0], again, done);
    }
    if (view !== v) return true;
    const frame = document.createElement('iframe');
    frame.title = '比較版本';
    frame.className = 'ed-compare-frame';
    frame.src = r.page;
    frame.style.visibility = 'hidden';
    // The page says `ready` before its pictures are in; loaded without that, it is not that page.
    const loaded = new Promise((res) => { v.ready = res; frame.addEventListener('load', res, { once: true }); });
    v.loading = frame;
    v.host.appendChild(frame);
    // WebKit says nothing of a page that was cut off: ask for it beside the frame.
    const look = () => setTimeout(async () => {
      if (v.loading !== frame || view !== v) return;
      const there = await fetch(r.page).then((res) => res.ok, () => false);
      if (v.loading !== frame || view !== v) return;
      if (!there) { v.ready(); return; }
      if (stillBlank(frame)) frame.src = r.page;
      look();
    }, 3000);
    look();
    await loaded;
    if (view !== v) return true;
    v.loading = null;
    const api = apiOf(frame);
    if (!api) { frame.remove(); return failed(v, lines, '比較的頁面沒有載入。', again, done); }
    const old = v.frame;
    v.frame = frame;
    Object.assign(v, { n: r.n, version: r.version, changes: r.changes, versions: r.versions, lines, failed: null });
    if (failCard) { dismissBannerEl(failCard); failCard = null; }
    api.versions(r.versions.map((o) => Object.assign({ on: o.id === r.version }, o)));
    api.canUndo(docState.stack.depth > v.depth);
    api.resume(place || null, !!focus);
    frame.style.visibility = '';
    v.host.querySelectorAll('.ed-compare-wait, .ed-compare-close').forEach((el) => el.remove());
    if (old) old.remove();
    if (!asking()) frame.contentWindow.focus();
    if (r.version === null) api.openPicker();
    return true;
  }
  let failCard = null;
  function failed(v, lines, why, again, done) {
    v.failed = lines;
    let el = null;
    el = showBanner((done ? '已還原成舊版，但無法重新比較：' : '無法比較：') + why, [{ label: '重試', onClick: () => { if (el) dismissBannerEl(el); if (failCard === el) failCard = null; again(); } }], null, 'error');
    failCard = el;
    return false;
  }

  // The text can change under the view: 復原 on a notice of the edit page. One that
  // could not be compared waits for 重試. And the keyboard is the view's again
  // once a card or a question over it is gone.
  let watching = 0;
  function watch() {
    watching = setInterval(() => {
      if (!view || busy) return;
      if (view.lines && view.lines !== docState.lines && view.failed !== docState.lines && commitsSettled()) { ask(again); return; }
      if (view.frame && document.activeElement === document.body && !asking()) view.frame.contentWindow.focus();
    }, 400);
  }
  let busy = 0;
  function ask(run) {
    busy++;
    queue = queue.then(run).catch(showUnexpectedFailure).then(() => { busy--; });
    return queue;
  }
  function again(done) {
    const api = frameApi();
    return view && view.settled && draw({ version: view.version === null ? undefined : view.version, place: api && api.place(), focus: true, done: done === true });
  }

  // ── one change back to what it was ──
  async function restore(id) {
    const v = view;
    const change = v.changes.find((c) => c.id === id);
    if (!change || !change.edit || v.lines !== docState.lines) return;
    const { start, end, lines } = change.edit;
    const result = docState.commit((st) => {
      const op = { startLine: start + 1, endLine: end, before: st.lines.slice(start, end), after: lines };
      st.stack.push(op);
      return { lines: lineOps.replaceLines(st.lines, op.startLine, op.endLine, op.after).lines, blocks: st.blocks, op };
    }, change.asIs);
    if (!(await safeRerenderAll(editRangeOf(result.op)))) { docState.rollback(result); setDirty(); if (frameApi()) frameApi().released(); return; }
    setDirty();
    if (view !== v) return; // closed while it was written
    if (await again(true) && frameApi()) frameApi().note('已還原成舊版，按「復原」可以取消。');
  }
  async function step(which) {
    const v = view;
    if (!v) return;
    await settleCommits();
    if (view !== v) return;
    const depth = docState.stack.depth;
    if (which === undo ? depth <= view.depth : !docState.stack.redoTail().length) return;
    await which();
    if (view === v && docState.lines !== v.lines) await again();
  }
  async function save() {
    await saveViaToolbar();
    if (!documentIsDirty() && frameApi()) frameApi().note('已儲存');
  }
  async function pickFile(file) {
    const v = view;
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(file.bytes); } catch (e) { text = null; }
    if (text === null || text.indexOf('\u0000') !== -1) {
      if (frameApi()) frameApi().note('「' + file.name + '」不是 UTF-8 文字檔，無法比較。');
      return;
    }
    let id;
    try { id = (await post('/api/compare/file', { name: String(file.name), text })).id; } catch (e) {
      if (view === v) failed(v, docState.lines, String(e.message).split('\n')[0], () => (view ? ask(() => view && view.settled && pickFile(file)) : openView({})));
      return;
    }
    if (view === v) await draw({ version: id });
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
    // A number of the list means a change of that comparison alone: a second press
    // waiting its turn finds the list numbered anew, and is dropped.
    restore: (id) => { const n = view.n; ask(() => view && view.n === n && restore(id)); },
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
    if (!e.isTrusted) return; // what was typed before, put in now that its turn has come
    if (view.settled && asking()) return; // 更新前儲存: its keys are its own
    const own = e.target && e.target.closest && e.target.closest('.ed-conflict, .ed-compare');
    if (own && ['Tab', 'Enter', ' ', 'Shift'].includes(e.key)) return;
    if (own && e.key === 'Escape' && own.matches('.ed-conflict')) return;
    e.stopImmediatePropagation();
    if (e.key === 'Tab' && view.settled) return;
    e.preventDefault();
    if (e.key === 'Escape') close();
    else if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'p' && view.frame) view.frame.contentWindow.print();
  }, true);
  // Words put together by an input method come without keys to hold back.
  window.addEventListener('compositionstart', (e) => {
    if (!view || asking() || !e.target.blur) return;
    e.stopImmediatePropagation();
    e.target.blur();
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
    if (v) openView({ version: v.version === null ? undefined : String(v.version), y: Number(v.y) || 0 });
  }

  return {
    openCompare, rememberForReload, restoreAfterReload,
  };
}

return { create };

});
