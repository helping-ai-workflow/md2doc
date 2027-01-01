'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageReviewPanel` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageReviewPanel = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 處理意見 and 匯入意見: the comments colleagues wrote in a review copy, beside the
// text, and what the author does with each (docs/claude/review.md). The server finds
// each comment's place in the Markdown and works out what 套用 writes; the page finds
// the same words in what is drawn and marks them, without putting anything into the
// document. 套用 is one undo step, and the comment is done for as long as that step
// stands: the file of comments says so once the document is saved.
//
// Document: blocks, commit, lines, rollback, stack.
// Render state: blocksCommits.
// State read: pendingStructure.
// State written: nothing.
// Gives: openReview, importReview, reviewSaved, hasComments, untold, unsent, keepReply.
function create(page) {
  const {
    pageState, renderState, ED, docState, contentEl, commitRangeEdit, switchAwayFrom, setDirty, safeRerenderAll,
    screenMatchesLines, retryPendingStructure, commitsSettled, settleCommits, toolbarTopInset, viewMode, setViewMode,
    showNotice, showError, showUnexpectedFailure, isSaveGesture, focusBlockAtLine,
    captureCaretForSave, restoreCaretForSave,
  } = page;
  const ui = window.md2docReviewUi;
  const places = window.md2docReviewPlace;
  const { el } = ui;
  const root = document.documentElement;
  const SETTLE_MS = 250;

  let list = null;          // the server's view of the comments; null until asked for
  let isOpen = false;
  let selected = null;
  let reply = null;         // { id, box }: the one reply being written
  // comment id -> { op, edited, suggest, told, telling }: the undo step that put its
  // suggestion in, which suggestion, and what the file was (is being) told of it
  const applied = new Map();

  // ── the server ──
  let asked = 0;
  let answered = 0;
  let readLines = null;     // the text the places in `list` are of
  let lastRead = '';
  async function ask(what, more) {
    const seq = ++asked;
    const lines = docState.lines;
    let res = null;
    let j = null;
    try {
      res = await fetch('/api/review', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(Object.assign({ fileId: ED.fileId, do: what, text: lines.join('\n') }, more)) });
      j = await res.json();
    } catch (e) { return { error: 'gone' }; }
    if (!res.ok) return { error: j.error, name: j.name };
    if (j.comments && seq > answered) {
      const kept = reply && reply.box.value.trim() && !j.comments.some((c) => c.id === reply.id) && (list || []).find((c) => c.id === reply.id);
      if (kept) j.comments.push(kept); // gone from the file, with a reply to it half written
      answered = seq; readLines = lines;
      const read = JSON.stringify(j.comments);
      if (read !== lastRead || !list) { lastRead = read; list = j.comments; forget(); draw(); }
    }
    return j;
  }
  // Somebody else has spoken since: another window opened it again, or a colleague's
  // newer words came in. Then it stands as the file says, not as this page remembers.
  function forget() {
    for (const [id, a] of applied) {
      const c = list.find((x) => x.id === id);
      if (c && (c.edited !== a.edited || c.suggest !== a.suggest || (c.status !== a.told && c.status !== a.telling))) applied.delete(id);
    }
  }
  function trouble(r) {
    if (r.error === 'damaged') return '意見檔「' + r.name + '」的內容損壞，無法讀取。檔案保持原樣，請修復或移走後再試一次。';
    if (r.error === 'too large') return '意見檔「' + r.name + '」超過 64 MB，無法讀取。檔案保持原樣。';
    if (r.error === 'full') return '意見檔「' + r.name + '」會超過 64 MB，沒有更新。';
    if (r.error === 'newer') return '意見檔「' + r.name + '」是較新版本的 md2doc 存的，請先更新 md2doc。';
    if (r.error === 'unknown comment') return '這則意見已經不在意見檔「' + r.name + '」裡，沒有更新。';
    if (r.error === 'unwritable') return '無法寫入意見檔「' + r.name + '」。請確認資料夾和檔案可以寫入。';
    return '編輯伺服器沒有回應，意見沒有更新。';
  }
  async function act(acts) {
    const r = await ask('act', { acts });
    if (r.error) showError(trouble(r), null, null);
    if (r.error === 'unknown comment') ask('view').catch(() => {});
    return !r.error;
  }

  // ── the panel ──
  const panel = el('aside', 'rv-cards rv-panel');
  panel.setAttribute('aria-label', '意見');
  panel.hidden = true;
  const head = el('div', 'rv-head');
  const count = el('b');
  const importBtn = ui.button('匯入意見', 'import');
  const closeBtn = ui.button('✕', 'close');
  closeBtn.title = '關閉';
  closeBtn.setAttribute('aria-label', '關閉');
  head.append(count, importBtn, closeBtn);
  const cards = el('div', 'rv-list');
  panel.append(head, cards);
  document.body.append(panel);
  // Pictures are outlined by boxes over them: a class on one in a paragraph would
  // be taken for the author's own HTML when that paragraph is written.
  const layer = el('div', 'rv-layer');
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);
  let figures = [];
  const marks = ui.marksOn((els) => { figures = els; outline(); });
  function outline() {
    layer.replaceChildren(...figures.map((f) => {
      const r = f.getBoundingClientRect();
      const b = el('div');
      b.style.cssText = 'left:' + (r.left + scrollX - 4) + 'px;top:' + (r.top + scrollY - 4) + 'px;width:' + (r.width + 8) + 'px;height:' + (r.height + 8) + 'px';
      return b;
    }));
  }

  // as it stands now: what was applied is done while its step is
  const isDone = (c) => (applied.has(c.id) ? docState.stack.has(applied.get(c.id).op) : c.status === 'done');
  const shown = () => isOpen && viewMode() === 'page';
  function setOpen(on) {
    isOpen = on;
    panel.hidden = !on;
    root.toggleAttribute('data-ed-review', on);
    place();
    draw();
  }
  function place() { // below the toolbar and whatever bar stands under it
    if (!isOpen) return;
    let top = toolbarTopInset();
    document.querySelectorAll('.ed-update').forEach((b) => { const r = b.getBoundingClientRect(); if (r.height && r.top < top + 60) top = Math.max(top, r.bottom); });
    panel.style.setProperty('--rv-top', top + 'px');
  }

  function drawMarks() {
    if (!shown() || !list) { marks.paint(null, []); return; }
    const text = ui.readPage(contentEl);
    marks.paint(text, list.filter((c) => c.place && !isDone(c))
      .map((c) => ({ id: c.id, index: places.find(text.text, c.place), length: c.place.key.length, on: c.id === selected })).filter((m) => m.index >= 0));
  }
  // While a press is under way, or a word is being composed, the cards stay as they
  // are: a button replaced between down and up is never clicked.
  let composing = false;
  let held = false;
  let late = false;
  function draw() {
    if (composing || held) { late = true; return; }
    late = false;
    const all = list || [];
    const at = (c) => (isDone(c) ? 2e9 : c.index < 0 ? 1e9 : c.index);
    const order = all.map((c, n) => [c, n]).sort((a, b) => at(a[0]) - at(b[0]) || a[1] - b[1]).map((x) => x[0]);
    count.textContent = '待處理 ' + all.filter((c) => !isDone(c)).length + ' 則';
    const focus = panel.contains(document.activeElement) ? document.activeElement : null;
    const caret = reply && focus === reply.box ? [reply.box.selectionStart, reply.box.selectionEnd] : null;
    const back = focus && focus.closest('[data-card]') && { card: focus.closest('[data-card]').dataset.card, act: focus.dataset.act };
    const top = panel.scrollTop;
    cards.replaceChildren(...(order.length ? order.map(cardOf) : [el('p', 'rv-mut', '還沒有意見。')]));
    panel.scrollTop = top;
    if (caret) { reply.box.focus(); reply.box.setSelectionRange(...caret); }
    else if (back) {
      const card = cards.querySelector('[data-card="' + back.card + '"]');
      const to = card && ((back.act && card.querySelector('[data-act="' + back.act + '"]')) || card);
      if (to) to.focus({ preventScroll: true });
    }
    drawMarks();
  }
  function cardOf(c) {
    const done = isDone(c) && !(reply && reply.id === c.id); // what is being written stays in sight
    const gone = !done && !c.place;
    const now = Object.assign({}, c, { status: done ? 'done' : 'open' });
    const o = { selected: c.id === selected, gone, you: '您' };
    if (done) o.buttons = [['重新開啟', 'open']];
    else if (reply && reply.id === c.id) {
      const row = el('div', 'rv-row');
      row.append(ui.button('送出', 'send', true), ui.button('取消', 'cancel'));
      o.below = [reply.label, row];
    } else {
      o.buttons = [['標示完成', 'done'], ['回覆', 'reply']];
      if (c.suggest) o.buttons.unshift(c.canApply ? ['套用', 'apply', true] : ['複製', 'copy']);
    }
    return ui.card(now, o);
  }

  function goTo(id) {
    let r = marks.rectOf(id);
    if (!r) {
      const c = list.find((x) => x.id === id);
      const rec = c && c.line >= 0 && docState.blocks.find((b) => b.startLine <= c.line + 1 && b.endLine > c.line);
      const block = rec && contentEl.querySelector('[data-block-id="' + rec.id + '"]');
      if (!block || isDone(c)) return;
      r = block.getBoundingClientRect();
    } else r = marks.across(id);
    const from = toolbarTopInset() + 12;
    const p = panel.getBoundingClientRect();
    const to = p.width < innerWidth ? innerHeight : p.top;
    if (r.top < from || Math.min(r.bottom, r.top + 80) > to) scrollBy(0, r.top - from - (to - from) / 3);
  }
  function select(id, card) {
    if (selected !== id) { selected = id; draw(); }
    const e = id && cards.querySelector('[data-card="' + id + '"]');
    if (e && card) e.scrollIntoView({ block: 'nearest' });
  }

  // ── 套用 ──
  // One after the other, in the order they were pressed; each once.
  const todo = new Set();
  let running = Promise.resolve();
  function apply(id) {
    if (todo.has(id)) return running;
    todo.add(id);
    running = running.catch(() => {}).then(() => applyOne(id)).finally(() => { todo.delete(id); });
    return running;
  }
  async function applyOne(id) {
    const c = (list || []).find((x) => x.id === id);
    if (!c || isDone(c)) return;
    if (renderState.blocksCommits && !(await screenMatchesLines())) return;
    if (pageState.pendingStructure && !(await retryPendingStructure())) return;
    if (!(await switchAwayFrom())) return;
    if (!commitsSettled()) await settleCommits();
    const lines = docState.lines;
    const r = await ask('plan', { id });
    if (r.error === 'cannot apply' || (!r.error && docState.lines !== lines)) { // the text moved on meanwhile
      await ask('view');
      showNotice('原文剛剛有修改，沒有套用。請再看一次這則意見。');
      return;
    }
    if (r.error) { showError(trouble(r), null, null); return; }
    goTo(id);
    // whole blocks: the lines between two of them belong to neither
    const p = r.plan;
    const over = docState.blocks.filter((b) => b.startLine <= p.endLine + 1 && b.endLine >= p.startLine + 1);
    const first = Math.min(p.startLine + 1, ...over.map((b) => b.startLine));
    const last = Math.max(p.endLine + 1, ...over.map((b) => b.endLine));
    const text = lines.slice(first - 1, p.startLine).concat(p.after, lines.slice(p.endLine + 1, last)).join('\n');
    const done = docState.commit((st) => commitRangeEdit(st, first, last, text, { verbatim: true }), true);
    if (done.op === null) return;
    if (!(await safeRerenderAll({ startLine: done.op.startLine, endLine: done.op.endLine, delta: done.op.after.length - done.op.before.length }))) {
      docState.rollback(done);
      return;
    }
    applied.set(id, { op: done.op, edited: c.edited, suggest: c.suggest, told: c.status });
    if (selected === id) selected = null;
    setDirty();
    draw();
    showNotice('已套用建議，按「復原」可以取消。');
  }
  // The document was written: now the file of comments may say what was applied,
  // and no longer what was taken back.
  function reviewSaved() {
    const acts = untold();
    if (acts.length) tell(acts).catch(showUnexpectedFailure);
  }
  async function tell(acts) {
    const of = acts.map((a) => [applied.get(a.id), a.act]);
    for (const [a, now] of of) a.telling = now;
    const ok = await act(acts);
    for (const [a, now] of of) { if (ok) a.told = now; if (a.telling === now) a.telling = null; }
  }
  // What the file does not say yet; a review copy made now has to.
  function untold() {
    const acts = [];
    for (const [id, a] of applied) {
      const c = (list || []).find((x) => x.id === id);
      const stands = docState.stack.has(a.op);
      if (c && stands !== (c.status === 'done')) acts.push({ id, act: stands ? 'done' : 'open', applied: stands });
    }
    return acts;
  }

  // ── the cards ──
  let wasIn = null; // where in the text one was before going to the panel: { el, line }
  contentEl.addEventListener('focusin', (e) => {
    const block = e.target.closest('[data-block-id]');
    const rec = block && docState.blocks.find((b) => String(b.id) === block.getAttribute('data-block-id'));
    wasIn = { el: e.target, line: rec ? rec.startLine : 0, caret: null };
  });
  function noteCaret() { const caret = wasIn && captureCaretForSave(); if (caret) wasIn.caret = caret; }
  panel.addEventListener('mousedown', noteCaret, true);
  panel.addEventListener('focusin', (e) => { if (!panel.contains(e.relatedTarget)) noteCaret(); });
  async function backToText() {
    document.activeElement.blur(); // it is hidden now, which the browser notices only later
    if (!commitsSettled()) await settleCommits(); // leaving the text wrote it: what is drawn of it is about to be replaced
    const at = scrollY;
    restoreCaretForSave(wasIn.caret);
    scrollTo(scrollX, at);
    if (document.activeElement !== document.body) return;
    if (wasIn.el.isConnected) wasIn.el.focus({ preventScroll: true });
    else if (wasIn.line) { const y = scrollY; focusBlockAtLine(wasIn.line, true); scrollTo(scrollX, y); } // drawn anew since
  }
  function startReply(id) {
    if (reply && reply.box.value.trim()) { showNotice('請先送出或取消目前的回覆。'); reply.box.focus(); return; }
    const label = ui.field('回覆', 'reply', '');
    reply = { id, label, box: label.querySelector('textarea') };
    reply.box.addEventListener('compositionstart', () => { composing = true; });
    reply.box.addEventListener('compositionend', () => { composing = false; if (late) draw(); });
    reply.box.addEventListener('input', () => { kept = false; });
    selected = id;
    draw();
    reply.box.focus();
  }
  async function sendReply() {
    const { id, box } = reply;
    const text = box.value.trim();
    if (!text) { box.focus(); return; }
    const sent = reply;
    if (sent.sending) return;
    sent.sending = true;
    if (await act([{ id, act: 'reply', reply: 'a-' + crypto.randomUUID(), text }]) && reply === sent) { reply = null; draw(); }
    sent.sending = false; // it failed: the words stay, to be sent again
  }
  function endReply() {
    const id = reply.id;
    reply = null;
    draw();
    const c = cards.querySelector('[data-card="' + id + '"]');
    if (c) c.focus();
    lastRead = ''; // a comment gone from the file was shown for this reply alone
    ask('view').catch(() => {});
  }
  // A reply half written goes along when the page loads itself anew; leaving with one warns.
  const REPLY_KEY = 'md2doc-reply:' + ED.fileId;
  let kept = false;
  const unsent = () => !!reply && !!reply.box.value.trim() && !kept;
  function keepReply() {
    if (!unsent()) return;
    try { sessionStorage.setItem(REPLY_KEY, JSON.stringify({ comment: list.find((c) => c.id === reply.id), text: reply.box.value })); kept = true; } catch (e) { /* private mode: leaving warns */ }
  }
  addEventListener('pagehide', keepReply);
  function restoreReply() {
    let was = null;
    try { was = JSON.parse(sessionStorage.getItem(REPLY_KEY) || 'null'); sessionStorage.removeItem(REPLY_KEY); } catch (e) { was = null; }
    if (!was || !was.comment) return;
    if (!list.some((c) => c.id === was.comment.id)) list.push(was.comment);
    setOpen(true);
    startReply(was.comment.id);
    reply.box.value = was.text;
  }
  async function press(what, id) {
    if (what === 'close') {
      const back = wasIn && panel.contains(document.activeElement);
      setOpen(false);
      if (back) await backToText();
    }
    else if (what === 'import') importReview();
    else if (what === 'apply') await apply(id);
    else if (what === 'done' || what === 'open') { if (await act([{ id, act: what }])) { applied.delete(id); draw(); } } // the author's own word, whatever is undone later
    else if (what === 'reply') startReply(id);
    else if (what === 'send') await sendReply();
    else if (what === 'cancel') endReply();
    else if (what === 'copy') {
      await navigator.clipboard.writeText(list.find((c) => c.id === id).suggest);
      showNotice('已複製建議的文字。');
    }
  }
  ui.onePress('.rv-panel button, .ed-toolbar-menu [data-review]');
  const letGo = () => { held = false; if (late) setTimeout(draw, 0); };
  let letting = 0;
  panel.addEventListener('pointerdown', () => { clearTimeout(letting); held = true; });
  for (const up of ['pointerup', 'pointercancel']) addEventListener(up, () => { if (held) letting = setTimeout(letGo, 300); }, true);
  addEventListener('click', () => { if (held) { clearTimeout(letting); letGo(); } }, true);
  panel.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); }); // the caret stays in the text
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const card = e.target.closest('[data-card]');
    const id = card && card.dataset.card;
    if (b) { press(b.dataset.act, id).catch(showUnexpectedFailure); return; }
    if (!id || e.target.closest('textarea') || !getSelection().isCollapsed) return;
    select(id);
    goTo(id);
  });
  panel.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    const inReply = reply && e.target === reply.box;
    if (e.key === 'Enter' && e.target.dataset.card) { e.preventDefault(); select(e.target.dataset.card); goTo(selected); }
    else if (inReply && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (!e.repeat) sendReply().catch(showUnexpectedFailure); }
    else if (inReply && e.key === 'Escape' && !reply.box.value.trim()) { e.preventDefault(); endReply(); }
    // A key pressed in a field is the field's, but for saving; on a card or a button
    // Ctrl+Z and the like are still the document's.
    if (inReply ? !isSaveGesture(e) : !(e.ctrlKey || e.metaKey || /^F\d/.test(e.key))) e.stopPropagation();
  });

  contentEl.addEventListener('click', (e) => {
    if (!shown() || !list || !getSelection().isCollapsed) return;
    if (figures.some((f) => !f.isConnected)) drawMarks(); // pressed right after a render
    const figure = figures.find((f) => f.contains(e.target));
    const ids = figure ? marks.ofFigure(figure) : [marks.at(e.clientX, e.clientY)].filter(Boolean);
    select(ids.length ? ids[(ids.indexOf(selected) + 1) % ids.length] : null, true);
  });

  // ── 匯入意見 ──
  const input = el('input');
  input.type = 'file';
  input.multiple = true;
  input.accept = '.html,.htm,text/html';
  input.hidden = true;
  input.setAttribute('data-review-import', '');
  panel.append(input); // not in <body>, where the picture picker puts its own
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    takeIn(files).catch(showUnexpectedFailure);
  });
  function importReview() { input.click(); }
  // Only the data block leaves the file, as text: the returned page itself is never
  // parsed, run or sent.
  async function dataOf(file) {
    const text = file.size > 300e6 ? '' : await file.text();
    const from = text.lastIndexOf('id="md2doc-review-data">');
    const to = from < 0 ? -1 : text.indexOf('<' + '/script>', from);
    if (to - from > 40e6) return 'id="md2doc-review-data">too long<' + '/script>'; // more than the server takes
    return to < 0 ? '' : text.slice(from, to) + '<' + '/script>';
  }
  async function takeIn(files) {
    let added = 0;
    let changed = 0;
    let unread = 0;
    let withdrawn = 0;
    let noted = 0;
    const bad = [];
    for (const f of files) {
      const r = await ask('import', { copy: await dataOf(f), acts: untold() });
      if (r.error === 'none') bad.push('「' + f.name + '」不是 md2doc 的審閱版。');
      else if (r.error === 'broken' || r.error === 'many') bad.push('「' + f.name + '」裡的意見無法讀取。');
      else if (r.error === 'other') bad.push('「' + f.name + '」是另一份文件的審閱版，沒有匯入。');
      else if (r.error === 'newer') bad.push('「' + f.name + '」或意見檔是較新版本的 md2doc 存的，請先更新 md2doc。');
      else if (r.error) { bad.push(trouble(r)); break; }
      else { added += r.added; changed += r.changed; unread += r.unread; withdrawn += r.withdrawn; noted += r.noted; }
    }
    if (list && list.length) setOpen(true);
    if (isOpen && viewMode() !== 'page') await setViewMode('page');
    if (unread) bad.push('有 ' + unread + ' 則意見的內容不完整，沒有匯入。');
    const took = added || changed || withdrawn ? '已匯入 ' + added + ' 則意見' + (changed ? '，更新 ' + changed + ' 則' : '') + (withdrawn ? '，撤回 ' + withdrawn + ' 則' : '') + '。' : '';
    if (bad.length) showError(took + bad.join(''), null, null);
    else if (files.length) showNotice(took || (noted ? '沒有新的意見。' : '沒有新的意見，這份之前已經匯入過了。'));
  }

  async function openReview() {
    if (viewMode() !== 'page') await setViewMode('page');
    const r = await ask('view');
    if (r.error) { showError(trouble(r), null, null); return; }
    setOpen(true);
  }

  // For the menu: as far as is known, then as the file says now (it may have come
  // from elsewhere since). One that cannot be read counts: opening it tells of it.
  function hasComments(tell) {
    tell(!!list && list.length > 0);
    ask('view').then((r) => { if (r.comments) tell(r.comments.length > 0); else if (r.error !== 'gone') tell(true); }).catch(() => {});
  }

  // ── the document changes ──
  let waiting = 0;
  function follow() {
    clearTimeout(waiting);
    if (!isOpen || !list || !list.length) return;
    waiting = setTimeout(() => {
      draw();
      if (docState.lines !== readLines) ask('view').catch(() => {});
    }, SETTLE_MS);
  }
  new MutationObserver(follow).observe(contentEl, { childList: true, subtree: true, characterData: true });
  new MutationObserver(() => { place(); draw(); }).observe(root, { attributes: true, attributeFilter: ['data-ed-view'] });
  new ResizeObserver(() => { if (isOpen) { place(); outline(); } }).observe(contentEl);
  let moving = 0;
  contentEl.addEventListener('scroll', () => { if (isOpen && figures.length) outline(); }, { passive: true, capture: true }); // a wide table
  addEventListener('scroll', () => { if (isOpen && !moving) moving = requestAnimationFrame(() => { moving = 0; place(); }); }, { passive: true });
  addEventListener('focus', () => { if (isOpen && !todo.size) ask('view').catch(() => {}); }); // another window may have taken some in

  if (ED.hasReview) {
    ask('view').then((r) => {
      if (r.error) showError(trouble(r), null, null);
      else { if (list.some((c) => c.status !== 'done')) setOpen(true); restoreReply(); }
    }).catch(showUnexpectedFailure);
  }

  return {
    openReview, importReview, reviewSaved, hasComments, untold, unsent, keepReply,
  };
}

return { create };

});
