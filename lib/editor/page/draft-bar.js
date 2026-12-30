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
  const { draftSession, icons, showNotice, showError, showUnexpectedFailure } = page;

  const LATER = '稍後再決定，草稿會保留';
  let bar = null;          // { el, key, chosen }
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
  const sizes = new ResizeObserver(() => {
    if (bar) root.style.setProperty('--ed-draft-h', bar.el.getBoundingClientRect().height + 'px');
  });
  function hide() {
    if (!bar) return;
    sizes.disconnect();
    root.style.removeProperty('--ed-draft-h');
    bar.el.remove();
    bar = null;
  }

  function show() {
    const offers = draftSession.offers().filter((o) => !later.has(o.id)).sort((a, b) => b.savedAt - a.savedAt);
    if (!offers.length) { hide(); return; }
    const key = JSON.stringify(offers.map((o) => [o.id, o.savedAt, o.changedOnDisk]));
    if (bar && bar.key === key) return;
    const kept = bar && offers.find((o) => o.id === bar.chosen);
    hide();
    build(offers, kept || offers[0], key);
  }

  function build(offers, first, key) {
    const layout = document.querySelector('.page-layout');
    if (!layout) return;
    const el = document.createElement('div');
    el.className = 'ed-update ed-draft';
    el.setAttribute('role', 'status');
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
    el.appendChild(row);
    const me = bar = { el, key, chosen: first.id };

    let armed = false;
    const chosen = () => offers.find((o) => o.id === me.chosen);
    const busy = (on) => acts.querySelectorAll('button, select').forEach((b) => { b.disabled = on; });
    const go = button('還原', 'ed-update-go ed-draft-go', () => { restore().catch(showUnexpectedFailure); });
    const drop = button('捨棄', 'ed-draft-drop', () => {
      if (!armed) { armed = true; drop.textContent = '再按一次確認捨棄'; return; }
      busy(true);
      draftSession.discard(me.chosen).catch((e) => { busy(false); showUnexpectedFailure(e); });
    });
    const close = button('', 'ed-update-close', () => { offers.forEach((o) => later.add(o.id)); hide(); });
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
      armed = false;
      drop.textContent = '捨棄';
    }
    async function restore() {
      const o = chosen();
      busy(true);
      let ok = false;
      try { ok = await draftSession.restore(o.id); } catch (e) { ok = false; }
      if (ok) { showNotice('已還原 ' + timeOf(o.savedAt) + ' 的內容，尚未儲存。按 Ctrl+Z 可以回到檔案目前的內容。'); return; }
      // Gone meanwhile (another tab took it): the offer goes, and nothing is said to be kept.
      await draftSession.look();
      busy(false);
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
    // A press on the bar keeps the caret where it was (the toolbar's rule).
    el.addEventListener('mousedown', (e) => { if (e.target.closest('button')) e.preventDefault(); });
    // Right under the toolbar: 「有新版本」 goes below it.
    layout.parentNode.insertBefore(el, document.querySelector('.ed-update') || layout);
    sizes.observe(el);
  }

  window.addEventListener('md2doc-draft-offer', show);
  show();

  return {
  };
}

return { create };

});
