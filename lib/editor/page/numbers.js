'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageNumbers` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageNumbers = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The numbers of figures, tables and sections that move with a step, on the page
// (owner-approved preview, 2027-01-01; docs/claude/numbering.md). The rules are
// lib/numbering.js: docState asks follow() after each write, and this says what
// moved (「已更新 N 處編號」, 復原), reminds of numbers that were wrong before
// (「N 處編號需要更新」, 更新編號), and paints a reference with no target red.
//
// Nothing is written on the text's own elements for it: a class or a title there
// would read as an edit. The colours are highlights (CSS.highlights), as the find
// bar's are, and the words that come up over a reference are on its block.
//
// Document: blocks, commit, lines, rollback, stack.
// State read: nothing.
// State written: nothing.
// Gives: follow, numberPatch, numbersDrawn, completeDraft, promiseAnchor, promisedTo, idFor, targetOf, goTo.
function create(page) {
  const {
    docState, contentEl, blockContentEl, blockElAtLine, showBanner, dismissBannerEl, viewMode, settleCommits, switchAwayFrom,
    undo, safeRerenderAll, editRangeOf, hideLinkCard, showUnexpectedFailure, setDirty,
  } = page;
  const numbering = window.md2docNumbering;
  const HL_DEAD = 'md2doc-ref-dead';
  const HL_FLASH = 'md2doc-number';
  const FLASH_MS = 2600; // the preview's

  // ── with a write ──
  // The id a new link to `target` (numbering.targets()) is written with.
  function idFor(target) {
    const had = target.id || promisedTo(target);
    if (had) return had;
    const id = numbering.idFor(docState.lines, target, promised.keys());
    promiseAnchor(id, target);
    return id;
  }
  // Anchors promised to a reference that is typed and not written yet (the @
  // menu): id → the target as numbering.targets() names it.
  const promised = new Map();
  function promiseAnchor(id, target) { promised.set(id, target); }
  function promisedTo(target) {
    for (const [id, t] of promised) if (t.kind === target.kind && t.title === target.title && t.label === target.label) return id;
    return null;
  }
  function promisedLines(lines) {
    if (!promised.size) return null;
    const out = new Map();
    const all = numbering.targets(lines);
    for (const [id, t] of promised) {
      const like = all.filter((x) => x.kind === t.kind && x.title === t.title && !x.id);
      const one = like.sort((a, b) => (b.label === t.label) - (a.label === t.label) || Math.abs(a.line - t.line) - Math.abs(b.line - t.line))[0];
      if (one) out.set(id, one.line);
    }
    return out;
  }
  // What the steps since the last drawing did, for the notice.
  let news = null; // { op, edits, changed, lost, moved, kept }
  // Every line a number was changed in, as it was and as it became: how a patch
  // knows a block that differs in its numbers only (numberPatch()).
  const numbered = new Set();
  // What earlier steps took out or left behind (numbering.settle()): the headings with a number that are
  // gone, for one that is put back in, and those that kept the number of another level, for the reminder.
  let gone = [];
  let left = [];
  function follow(before, after, op) {
    const r = numbering.settle(before, after, { op, pending: promisedLines(after), gone, left });
    if (r.gone.length) gone = [...new Set(r.gone.concat(gone))].slice(0, 500);
    if (r.left.length) left = [...new Set(r.left)].slice(-500);
    if (r.changed || r.lost || r.moved || r.kept || r.edits.length) {
      news = { op, edits: r.edits, changed: (news ? news.changed : 0) + r.changed, lost: r.lost || !!(news && news.lost), moved: r.moved || !!(news && news.moved), kept: r.kept };
    }
    noteLines(r.edits);
    return r.edits.length ? r.edits.map((e) => ({ line: e.line, before: e.before, after: e.after })) : null;
  }
  function noteLines(edits) {
    if (numbered.size > 20000) numbered.clear();
    for (const e of edits) numbered.add(e.before).add(e.after);
  }
  // A draft holds typing that is not written yet: the numbers and anchors its
  // write would bring, brought.
  function completeDraft(lines) {
    if (lines === docState.lines) return lines;
    const was = docState.lines;
    let from = 0;
    while (from < was.length && from < lines.length && was[from] === lines[from]) from++;
    let tail = 0;
    while (tail < was.length - from && tail < lines.length - from && was[was.length - 1 - tail] === lines[lines.length - 1 - tail]) tail++;
    const op = { startLine: from + 1, endLine: was.length - tail, before: was.slice(from, was.length - tail), after: lines.slice(from, lines.length - tail) };
    return numbering.settle(was, lines, { op, pending: promisedLines(lines), gone, left }).lines;
  }

  // ── put on the page ──
  // `el` is a kept block, drawn from `oldPart`; `newPart` is what the render says
  // it is now. When the two differ in numbers, anchors and addresses only, answers
  // a function that writes those differences into `el`, node by node, so that
  // everything between the write and a number far below it stays as it is. Else null.
  const CAP_ATTRS = / data-cap-(?:n|prefix)="[^"]*"/g;
  const ID_ATTR = / data-block-id="\d+"/;
  function numberPatch(el, oldPart, newPart, rec) {
    const a = oldPart.replace(ID_ATTR, '');
    const b = newPart.replace(ID_ATTR, '');
    if (a.replace(CAP_ATTRS, '') === b.replace(CAP_ATTRS, '')) return () => syncAttrs(el, drawn(newPart), ['data-cap-n', 'data-cap-prefix']);
    if (!rec || !docState.lines.slice(rec.startLine - 1, rec.endLine).some((l) => numbered.has(l))) return null;
    if (el.contains(document.activeElement)) return null; // the caret's own block is drawn anew, as ever
    const was = drawn(oldPart);
    const now = drawn(newPart);
    const [live, from, to] = [el, was, now].map((x) => blockContentEl(x));
    if (!live || !from || !to || !sameBut(was, now, ['data-block-id', 'data-cap-n', 'data-cap-prefix'])) return null;
    const work = [];
    if (!pair(live, from, to, work)) return null;
    return () => { work.forEach((run) => run()); syncAttrs(el, now, ['data-cap-n', 'data-cap-prefix']); };
  }
  function drawn(part) {
    const t = document.createElement('template');
    t.innerHTML = part;
    return t.content.firstElementChild;
  }
  function syncAttrs(el, now, names) {
    for (const n of names) {
      const v = now.getAttribute(n);
      if (v === null) el.removeAttribute(n); else if (el.getAttribute(n) !== v) el.setAttribute(n, v);
    }
  }
  function sameBut(a, b, names) {
    const rest = (x) => Array.from(x.attributes).filter((t) => !names.includes(t.name)).map((t) => t.name + '=' + t.value).join('\n');
    return rest(a) === rest(b);
  }
  const OWN = ['id', 'href', 'data-md2doc-anchor'];
  function pair(live, was, now, work) {
    if (live.nodeName !== now.nodeName || was.nodeName !== now.nodeName || !sameBut(was, now, OWN)) return false;
    const names = OWN.filter((n) => was.getAttribute(n) !== now.getAttribute(n));
    if (names.length) work.push(() => syncAttrs(live, now, names));
    const l = Array.from(live.childNodes);
    const w = Array.from(was.childNodes);
    const n = Array.from(now.childNodes);
    if (l.length !== w.length || w.length !== n.length) return false;
    for (let i = 0; i < n.length; i++) {
      if (w[i].isEqualNode(n[i])) continue; // whatever the page made of it (a formula) stays
      if (n[i].nodeType === 1) { if (l[i].nodeType !== 1 || w[i].nodeType !== 1 || !pair(l[i], w[i], n[i], work)) return false; continue; }
      if (l[i].nodeType !== n[i].nodeType || l[i].data !== w[i].data) return false;
      if (w[i].data !== n[i].data) work.push(() => replaceMiddle(l[i], n[i].data));
    }
    return true;
  }
  // Only the characters that differ, so a selection beside them keeps its place.
  function replaceMiddle(node, text) {
    const old = node.data;
    let from = 0;
    while (from < old.length && from < text.length && old[from] === text[from]) from++;
    let tail = 0;
    while (tail < old.length - from && tail < text.length - from && old[old.length - 1 - tail] === text[text.length - 1 - tail]) tail++;
    node.replaceData(from, old.length - tail - from, text.slice(from, text.length - tail));
  }

  // ── what is said ──
  let notice = null;   // { el, top: the newest step as it came up, stale: it also spoke of wrong numbers }: 「已更新 N 處編號」
  let reminder = null; // 「N 處編號需要更新」
  let staleBefore = 0;
  function closeNotice() { if (notice) { dismissBannerEl(notice.el); notice = null; } }
  function closeReminder() { if (reminder) { dismissBannerEl(reminder); reminder = null; } }
  // After every render, and once the page is up.
  function numbersDrawn() {
    const said = news;
    news = null;
    for (const id of promised.keys()) if (docState.lines.some((l) => l.includes('id="' + id + '"'))) promised.delete(id);
    const now = numbering.look(docState.lines, left);
    paintDead(now.dead);
    if (viewMode() !== 'page') return; // the Markdown pane reminds when it is left
    const stands = !!said && docState.stack.has(said.op);
    // The notice of the step before goes; what it said of wrong numbers is still so.
    const owed = !!notice && docState.stack.top() !== notice.top && notice.stale;
    if (notice && docState.stack.top() !== notice.top) closeNotice();
    if (!now.stale) closeReminder();
    const grew = now.stale && (now.stale !== staleBefore || owed || (stands && said.moved));
    staleBefore = now.stale;
    if (stands && said.edits.length) flash(said.edits);
    // The card of something that went wrong is not taken off the screen for this.
    if (document.querySelector('.ed-conflict[data-level="error"]')) { if (grew) staleBefore = -1; return; }
    const dead = now.dead.length ? '有 ' + now.dead.length + ' 處引用找不到目標' : '';
    const kept = stands && said.kept ? said.kept + ' 處編號沒有上一層可依，保持不變' : '';
    if (stands && (said.changed || (said.lost && dead) || kept)) {
      const words = [said.changed ? '已更新 ' + said.changed + ' 處編號' : '', kept, dead, now.stale ? now.stale + ' 處編號需要更新' : ''].filter(Boolean).join('，');
      tell(words, said.op, !!now.stale);
    } else if (grew) remind(now.stale, dead);
  }
  function tell(words, op, alsoStale) {
    reminder = null;
    const buttons = [{ label: '復原', onClick: () => takeBack(op).catch(showUnexpectedFailure) }];
    if (alsoStale) buttons.push({ label: '更新編號', alt: true, onClick: () => updateNumbers().catch(showUnexpectedFailure) });
    notice = { top: docState.stack.top(), stale: !!alsoStale, el: showBanner(words, buttons, null, 'notice', { className: 'ed-choice' }) };
  }
  function remind(n, dead) {
    notice = null;
    reminder = showBanner([n + ' 處編號需要更新', dead].filter(Boolean).join('，'), [
      { label: '更新編號', onClick: () => updateNumbers().catch(showUnexpectedFailure) },
      { label: '關閉', alt: true, onClick: closeReminder },
    ], null, 'notice', { persist: true, className: 'ed-choice' });
  }
  // The step whose numbers it is, also when something was typed since.
  async function takeBack(op) {
    closeNotice();
    await settleCommits();
    if (!(await switchAwayFrom())) return;
    for (let i = 0; i < 3 && docState.stack.has(op); i++) await undo();
  }
  // Every number as the document's own way of numbering wants it, one step.
  async function updateNumbers() {
    closeReminder();
    closeNotice();
    await settleCommits();
    if (!(await switchAwayFrom())) return;
    const all = numbering.updateAll(docState.lines, left);
    if (!all.edits.length) return;
    const result = docState.commit((st) => {
      const [first, ...rest] = all.edits;
      const op = { startLine: first.line + 1, endLine: first.line + 1, before: [first.before], after: [first.after],
        also: rest.map((e) => ({ line: e.line, before: e.before, after: e.after })) };
      st.stack.push(op);
      return { lines: numbering.applyEdits(st.lines, all.edits), blocks: st.blocks, op };
    }, true);
    noteLines(all.edits);
    news = { op: result.op, edits: all.edits, changed: all.changed, lost: false, moved: false };
    if (!(await safeRerenderAll(editRangeOf(result.op)))) docState.rollback(result);
    setDirty();
  }

  // ── what is painted ──
  const canPaint = () => !!(window.CSS && CSS.highlights && typeof window.Highlight === 'function');
  function rangeOf(node, from, to) {
    const r = document.createRange();
    if (from === undefined) r.selectNodeContents(node); else { r.setStart(node, from); r.setEnd(node, to); }
    return r;
  }
  const idOfLink = (a) => { const h = a.getAttribute('href') || ''; if (h[0] !== '#') return null; try { return decodeURIComponent(h.slice(1)); } catch (e) { return h.slice(1); } };
  let deadIds = new Set();
  function paintDead(dead) {
    deadIds = new Set(dead.map((r) => r.id).filter((id) => !promised.has(id)));
    paintDeadNow();
  }
  function paintDeadNow() {
    if (!canPaint()) return;
    const ranges = !deadIds.size ? [] : Array.from(contentEl.querySelectorAll('a[href^="#"]')).filter((a) => deadIds.has(idOfLink(a))).map((a) => rangeOf(a));
    if (ranges.length) CSS.highlights.set(HL_DEAD, new window.Highlight(...ranges)); else CSS.highlights.delete(HL_DEAD);
  }
  // Typing and the undo of typing make a paragraph's nodes anew.
  let repaint = 0;
  contentEl.addEventListener('input', () => {
    if (!deadIds.size || repaint) return;
    repaint = requestAnimationFrame(() => { repaint = 0; paintDeadNow(); });
  });
  let flashEnds = 0;
  function flash(edits) {
    if (!canPaint()) return;
    const ranges = [];
    for (const e of edits) {
      const rec = docState.blocks.filter((b) => b.startLine <= e.line + 1 && b.endLine > e.line).pop();
      const el = rec && contentEl.querySelector('.ed-block[data-block-id="' + rec.id + '"]');
      const surface = el && blockContentEl(el);
      if (surface) ranges.push(...changedNumbers(surface, e, docState.lines.slice(rec.startLine - 1, e.line)));
    }
    if (ranges.length) paintFlash(ranges);
  }
  function paintFlash(ranges) {
    CSS.highlights.set(HL_FLASH, new window.Highlight(...ranges));
    clearTimeout(flashEnds);
    flashEnds = setTimeout(() => CSS.highlights.delete(HL_FLASH), FLASH_MS);
  }
  // Where the numbers an edit wrote are in the block as it is drawn: the source in
  // front of one shows as many digits as the block does. `above`: the block's lines over it.
  const shownDigits = (md) => md.replace(/^[ \t]*\d+[.)][ \t]/, '').replace(/<[^>]*>|\]\([^)]*\)/g, '').replace(/\D/g, '').length;
  function changedNumbers(surface, edit, above) {
    const digits = []; // [text node, offset] of each digit shown
    const walk = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) for (let i = 0; i < n.data.length; i++) if (/\d/.test(n.data[i])) digits.push([n, i]);
    const out = [];
    let shift = 0;
    for (const c of (edit.steps ? edit.steps[1] : edit.cuts)) {
      const col = c.col + shift;
      shift += c.text.length - c.remove;
      const num = (/^\d+(?:\D\d+)*/.exec(c.text) || [''])[0];
      const at = num && digits[shownDigits(above.concat(edit.after.slice(0, col)).join('\n'))];
      if (at && at[0].data.startsWith(num, at[1])) out.push(rangeOf(at[0], at[1], at[1] + num.length));
    }
    return out;
  }

  // ── over a reference ──
  // What a link to a place in the file leads to: { kind, label, title, line },
  // 'dead', or null for any other link.
  function targetOf(a) {
    const id = idOfLink(a);
    if (!id) return null;
    if (promised.has(id)) return promised.get(id);
    if (deadIds.has(id)) return 'dead';
    return numbering.targetOf(docState.lines, id);
  }
  let tipOn = null;
  contentEl.addEventListener('mouseover', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (tipOn) { tipOn.removeAttribute('title'); tipOn = null; }
    const to = a && targetOf(a);
    const block = to && a.closest('.ed-block');
    if (!block || a.title) return;
    tipOn = block;
    block.title = to === 'dead' ? '找不到引用的目標' : to.kind === 'sec' && to.label === to.title ? to.title : to.label + (to.title ? '：' + to.title : '');
  });

  // A plain click on one goes there; the caret is left where it was pressed.
  function goTo(id) {
    const to = numbering.targetOf(docState.lines, id);
    const el = (to && blockElAtLine(to.line + 1)) || document.getElementById(id);
    if (!el) return false;
    // A section at the top, as from the outline; a figure or table with what is around it, when it fits.
    const whole = to && to.kind !== 'sec' && el.getBoundingClientRect().height < window.innerHeight * 0.7;
    el.scrollIntoView({ block: whole ? 'center' : 'start' });
    hideLinkCard();
    const said = (to && blockElAtLine(to.capLine + 1)) || el; // of a figure its caption: a picture has no words
    if (canPaint()) {
      const r = rangeOf(blockContentEl(said) || said);
      const own = said.querySelector('.heading-anchor'); // the # beside a heading's text
      if (own) r.setEndBefore(own);
      paintFlash([r]);
    }
    return true;
  }
  contentEl.addEventListener('click', (e) => {
    const a = e.target.closest && e.target.closest('a[href^="#"]');
    if (!a || e.button !== 0 || e.shiftKey || e.altKey || e.defaultPrevented) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return; // words of it were selected
    const id = idOfLink(a);
    if (id && goTo(id)) e.preventDefault();
  });

  return {
    follow, numberPatch, numbersDrawn, completeDraft, promiseAnchor, promisedTo, idFor, targetOf, goTo,
  };
}

return { create };

});
