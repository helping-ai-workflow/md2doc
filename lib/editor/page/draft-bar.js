'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageDraftBar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageDraftBar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The bar under the toolbar that offers the text a crash or a closed tab left unsaved
// (owner's choice A, 2026-12-30). What there is to offer, and what 還原 and 捨棄 do, is
// ./drafts.js's; it says when that changes (`md2doc-draft-offer`). The page shows the file until
// 還原 is pressed. It is a `.ed-update` bar, so whatever hides or prints without that one does
// the same here.
//
// State read: nothing.
// State written: nothing.
// Gives: nothing.
function create(page) {
  const { draftSession, icons, showNotice, showError, showServerStoppedCard, showUnexpectedFailure } = page;

  const LATER = '稍後再決定，草稿會保留';
  const MEANT_MS = 500;    // a second press of 捨棄 sooner than this is not one that was meant
  let bar = null;          // { key, chosen, disarm }
  const later = new Set(); // put off with ✕: not shown again on this page

  // 12月30日 08:47, in the computer's own time zone. Not Intl: engines differ in
  // the spaces and in how midnight is written.
  function timeOf(ms) {
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  function button(label, cls, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }
  const root = document.documentElement;
  const layout = document.querySelector('.page-layout');
  const content = document.querySelector('.content');
  // The status region is on the page, empty, before it says anything: a screen reader
  // reads what is put into a region it knows, and may not read one that comes filled.
  // Right under the toolbar: 「有新版本」 goes below it.
  const el = document.createElement('div');
  el.className = 'ed-draft';
  el.setAttribute('role', 'status');
  // A press on the bar keeps the caret where it was (the toolbar's rule).
  el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
  if (layout) layout.parentNode.insertBefore(el, document.querySelector('.ed-update') || layout);
  const sizes = new ResizeObserver(() => {
    if (bar) root.style.setProperty('--ed-draft-h', el.getBoundingClientRect().height + 'px');
  });

  // The bar is in the page's flow and comes late when another md2doc has just ended: the
  // text being read stays where it is on the screen. At the very top there is nothing to
  // scroll by without putting the title under the bar, so there the page moves down.
  function keepingPlace(change) {
    const before = content.getBoundingClientRect().top;
    change();
    const by = content.getBoundingClientRect().top - before;
    if (by && window.scrollY > 0) window.scrollBy({ top: by, behavior: 'instant' });
  }

  // Where the focus was before it came into the bar, and the caret there.
  let cameFrom = null;
  el.addEventListener('focusin', (e) => {
    const was = e.relatedTarget;
    if (was && el.contains(was)) return;
    const sel = window.getSelection();
    cameFrom = { was, range: was && sel.rangeCount ? sel.getRangeAt(0).cloneRange() : null };
  });
  const inBar = () => el.contains(document.activeElement);
  const nowhere = () => !document.activeElement || document.activeElement === document.body;
  // Back there, or into the document when that is gone; the page is not scrolled.
  function goHome() {
    const { was, range } = cameFrom || {};
    cameFrom = null;
    if (was && was.isConnected) {
      was.focus({ preventScroll: true });
      if (range && was.isContentEditable && was.contains(range.startContainer) && was.contains(range.endContainer)) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
      }
      if (!nowhere()) return;
    }
    content.tabIndex = -1;
    content.addEventListener('blur', () => content.removeAttribute('tabindex'), { once: true });
    content.focus({ preventScroll: true });
  }

  function empty() {
    if (!bar) return;
    bar.disarm();
    bar = null;
    sizes.disconnect();
    root.style.removeProperty('--ed-draft-h');
    el.textContent = '';
    el.classList.remove('ed-update');
  }

  function show() {
    const offers = draftSession.offers().filter((o) => !later.has(o.id)).sort((a, b) => b.savedAt - a.savedAt);
    const held = inBar() ? document.activeElement.className : null;
    if (!offers.length) {
      if (bar) keepingPlace(empty);
      if (held !== null) goHome();
      return;
    }
    const key = JSON.stringify(offers.map((o) => [o.id, o.savedAt, o.changedOnDisk]));
    if (bar && bar.key === key) return;
    const kept = bar && offers.find((o) => o.id === bar.chosen);
    keepingPlace(() => { empty(); build(offers, kept || offers[0], key); });
    // Drawn anew under the reader's hands: the same control has the focus.
    const same = held !== null && [...el.querySelectorAll('button, select')].find((b) => b.className === held);
    if (same) same.focus({ preventScroll: true });
    else if (held !== null) goHome();
  }

  function build(offers, first, key) {
    const row = document.createElement('div');
    row.innerHTML = icons.svg('history', 16);
    const text = document.createElement('span');
    text.className = 'ed-update-text';
    const line = document.createElement('span');
    const note = document.createElement('small');
    note.className = 'ed-draft-note';
    text.append(line, note);
    const acts = document.createElement('span');
    acts.className = 'ed-draft-acts';
    row.append(text, acts);
    const me = bar = { key, chosen: first.id, disarm };

    let armed = false;
    let pressedAt = 0;
    const chosen = () => offers.find((o) => o.id === me.chosen);
    const busy = (on) => acts.querySelectorAll('button, select').forEach((b) => { b.disabled = on; });
    const go = button('還原', 'ed-update-go ed-draft-go', () => { restore().catch(showUnexpectedFailure); });
    // The second press has to be one of its own: not the other half of a double click, nor
    // the repeats of an Enter held down (each starts the wait anew).
    const drop = button('捨棄', 'ed-draft-drop', (e) => {
      const since = e.timeStamp - pressedAt;
      pressedAt = e.timeStamp;
      if (!armed) { arm(); return; }
      if (e.detail > 1 || since < MEANT_MS) return;
      pressed(drop, () => draftSession.discard(me.chosen)).catch((err) => {
        // fetch() rejects with a TypeError when nothing answered; an answer has a status.
        if (err && err.status === undefined && err instanceof TypeError) showServerStoppedCard();
        else if (err && err.status !== undefined) showError('無法捨棄：' + (err.reason || '編輯伺服器回報錯誤（' + err.message + '）') + '。', null, null);
        else showUnexpectedFailure(err);
      });
    });
    // Anything done elsewhere takes the question back. (The focus alone would not tell: a
    // press on the bar leaves it in the document.)
    const ELSEWHERE = ['pointerdown', 'keydown', 'focusin'];
    const elsewhere = (e) => { if (!drop.contains(e.target)) disarm(); };
    function arm() {
      armed = true;
      drop.textContent = '再按一次確認捨棄';
      ELSEWHERE.forEach((type) => document.addEventListener(type, elsewhere, true));
    }
    function disarm() {
      armed = false;
      drop.textContent = '捨棄';
      ELSEWHERE.forEach((type) => document.removeEventListener(type, elsewhere, true));
    }
    const close = button('', 'ed-update-close', () => { offers.forEach((o) => later.add(o.id)); show(); });
    close.title = LATER;
    close.setAttribute('aria-label', LATER);
    close.innerHTML = icons.svg('x', 16);

    function paint() {
      const o = chosen();
      row.className = 'ed-update-bar' + (o.changedOnDisk ? ' warn' : '');
      line.textContent = offers.length > 1 ? '找到 ' + offers.length + ' 份沒有儲存的內容。請選擇要還原的時間。'
        : '找到上次沒有儲存的內容，最後修改時間是 ' + timeOf(o.savedAt) + '。';
      note.textContent = o.changedOnDisk ? '這個檔案在那之後已在別處被修改。還原不會直接覆寫檔案，儲存時會再請你選擇。' : '';
      note.hidden = !o.changedOnDisk;
      disarm();
    }
    // The controls are off while `run` is out, which would drop the focus on <body>: it
    // goes home when the bar has done its work, and back to `control` when it has not.
    async function pressed(control, run) {
      const had = !nowhere();
      if (inBar()) document.activeElement.blur();
      busy(true);
      try { return await run(); } finally {
        busy(false);
        if (had && nowhere()) {
          if (bar === me && draftSession.offers().some((x) => x.id === me.chosen)) control.focus({ preventScroll: true });
          else goHome();
        }
      }
    }
    async function restore() {
      const o = chosen();
      let ok = false;
      try { ok = await pressed(go, () => draftSession.restore(o.id)); } catch (e) { ok = false; }
      if (ok) { showNotice('已還原 ' + timeOf(o.savedAt) + ' 的內容，尚未儲存。按 Ctrl+Z 可以回到檔案目前的內容。'); return; }
      // Gone meanwhile (another tab took it): the offer goes, and nothing is said to be kept.
      await draftSession.look();
      if (draftSession.offers().some((x) => x.id === o.id)) showError('無法還原這份內容，草稿仍保留。請稍後再試。', null, null);
    }

    if (offers.length > 1) {
      const pick = document.createElement('select');
      pick.className = 'ed-draft-pick';
      pick.setAttribute('aria-label', '草稿時間');
      // Two of the same minute would read the same: those have their seconds too.
      const times = offers.map((o) => timeOf(o.savedAt));
      const label = (o) => {
        const time = timeOf(o.savedAt);
        return times.filter((x) => x === time).length < 2 ? time : time + ':' + String(new Date(o.savedAt).getSeconds()).padStart(2, '0');
      };
      offers.forEach((o) => {
        const item = document.createElement('option');
        item.value = o.id;
        item.textContent = label(o);
        item.selected = o.id === me.chosen;
        pick.appendChild(item);
      });
      pick.addEventListener('change', () => { me.chosen = pick.value; paint(); });
      acts.appendChild(pick);
    }
    acts.append(go, drop, close);
    paint();
    el.classList.add('ed-update');
    el.appendChild(row);
    sizes.observe(el);
  }

  if (layout && content) {
    window.addEventListener('md2doc-draft-offer', show);
    show();
  }

  return {
  };
}

return { create };

});
