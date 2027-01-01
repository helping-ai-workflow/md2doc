'use strict';
/* The commenting tools of a review copy (lib/review-copy.js): inlined at the end of
   its page, so it must never contain a closing script tag. Works from a file, with no
   network. What was written is kept twice: in the browser as it is typed, and in the
   HTML that 儲存意見 makes. Notes: docs/claude/review.md. */
(function () {
  const ui = window.md2docReviewUi;
  const places = window.md2docReviewPlace;
  // md2doc's own stand after the document's, which may hold some that look the same
  const nonce = document.currentScript.nonce;
  const own = (sel) => [...document.querySelectorAll('body script[data-rv]' + sel)].filter((s) => s.nonce === nonce);
  const dataEl = own('#md2doc-review-data')[0];
  const main = document.getElementById('md2doc-content');
  if (!ui || !dataEl || !main) return;
  const data = JSON.parse(dataEl.textContent);

  // ── what is remembered in this browser ──
  const ME = 'md2doc-review-me';
  const DRAFT = 'md2doc-review:' + data.review.id;
  const load = (key) => { try { return JSON.parse(localStorage.getItem(key)) || null; } catch (e) { return null; } };
  const store = (key, v) => { try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch (e) { return false; } };
  const newId = (p) => p + Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, '0')).join('');
  const me = Object.assign({ id: newId('w-'), name: '' }, load(ME));
  store(ME, me);

  // Of this reader's: written or changed here (`own`), deleted here (`gone`: { id, by, date }), and
  // whether the last 儲存意見 had it all (`dirty`). Another tab may have written it too.
  let draft = { own: {}, gone: [], dirty: false, form: null };
  function readDraft() {
    const d = load(DRAFT);
    if (d && d.own && Array.isArray(d.gone) && d.gone.every((r) => r && r.id)) draft = Object.assign({ form: null }, d);
  }
  const keep = () => store(DRAFT, draft);
  readDraft();

  const newer = (a, b) => String(a.edited || a.date || '') > String(b.edited || b.date || '');
  function comments() {
    const byId = new Map(data.comments.map((c) => [c.id, c]));
    for (const c of Object.values(draft.own)) if (!byId.has(c.id) || newer(c, byId.get(c.id))) byId.set(c.id, c);
    draft.gone.forEach((r) => byId.delete(r.id));
    return [...byId.values()];
  }
  const isMine = (c) => c.by === me.id || (!!me.name && c.author === me.name);

  // ── the page's own text ──
  let page = null;
  const text = () => page || (page = ui.readPage(main));
  const found = new Map(); // id -> index, for the text as it is drawn now
  function indexOf(c) {
    if (!c.place) return -1;
    if (!found.has(c.id)) found.set(c.id, places.find(text().text, c.place));
    return found.get(c.id);
  }

  // ── the bar, the cards, the button beside a selection ──
  const el = ui.el;
  const bar = el('div', 'rv-bar');
  const count = el('span', 'rv-count');
  const save = ui.button('儲存意見', 'save');
  const label = data.review.label || '';
  bar.append(el('b', '', data.name), el('span', 'rv-mut rv-label', /^送審版/.test(label) ? label : '審閱版 ' + label), el('span', 'rv-sp'), count, save);
  const cards = el('aside', 'rv-cards');
  cards.setAttribute('aria-label', '意見');
  const float = ui.button('留意見', 'comment');
  float.className = 'rv-float';
  float.hidden = true;
  const mobileBar = document.querySelector('.mobile-bar');
  if (mobileBar) mobileBar.after(bar); else document.body.prepend(bar);
  document.querySelector('.page-layout').after(cards);
  document.body.append(float);

  let selected = null;  // the comment whose card and mark stand out
  let form = null;      // { id (when one is changed), index, length, place, quote, figure, text, suggest }
  let picked = null;    // what 留意見 would be about: { index, length }
  let figures = [];
  const marks = ui.marksOn((list) => {
    figures.filter((f) => !list.includes(f)).forEach((f) => f.classList.remove('rv-fig'));
    list.forEach((f) => f.classList.add('rv-fig'));
    figures = list;
  });

  function drawMarks() {
    const list = comments().map((c) => ({ id: c.id, index: c.status === 'done' ? -1 : indexOf(c), length: c.place ? c.place.key.length : 0, on: c.id === selected }));
    if (form && form.place && !form.id) list.push({ id: null, index: places.find(text().text, form.place), length: form.place.key.length, on: true });
    marks.paint(text(), list.filter((m) => m.index >= 0));
  }
  function inOrder() {
    const at = (c) => { const i = indexOf(c); return i < 0 ? Infinity : i; };
    return comments().map((c, n) => [c, n]).sort((a, b) => (a[0].status === 'done') - (b[0].status === 'done') || (at(a[0]) === at(b[0]) ? a[1] - b[1] : at(a[0]) - at(b[0]))).map((x) => x[0]);
  }
  function draw() {
    const list = inOrder();
    count.textContent = list.length + ' 則意見';
    const top = cards.scrollTop;
    const nodes = list.map((c) => (form && form.id === c.id ? formCard() : ui.card(c, {
      selected: c.id === selected, gone: c.status !== 'done' && indexOf(c) < 0, you: '作者',
      buttons: isMine(c) ? [['編輯', 'edit'], ['刪除', 'remove']] : [],
    })));
    if (form && !form.id) nodes.unshift(formCard());
    if (!nodes.length) nodes.push(el('p', 'rv-mut', '還沒有意見。'), el('p', 'rv-mut', '選取一段文字，再按「留意見」。也可以點圖片。'));
    document.documentElement.dataset.rv = form ? 'form' : list.length ? 'some' : 'none';
    cards.replaceChildren(...nodes);
    cards.scrollTop = top;
    drawMarks();
  }

  function formCard() {
    const e = el('div', 'rv-card rv-sel rv-form');
    e.append(el('q', '', form.quote), ui.field('您的姓名', 'name', form.name, { input: true }), ui.field('意見', 'text', form.text));
    if (!form.figure) e.append(ui.field('建議改成（可不填）', 'suggest', form.suggest, { line: true }));
    const row = el('div', 'rv-row');
    row.append(ui.button(form.id ? '完成' : '新增', 'add', true), ui.button('取消', 'cancel'));
    if (form.figure && !form.id) row.append(ui.button('放大圖片', 'zoom'));
    e.append(row);
    e.addEventListener('input', () => {
      for (const k of ['name', 'text', 'suggest']) { const b = e.querySelector('[name=' + k + ']'); if (b) form[k] = b.value; }
      draft.form = form;
      keep();
    });
    return e;
  }
  const was = (c, k) => ((c && c[k]) || '').trim();
  // words in the form that are nowhere else yet
  function unsaved() {
    if (!form) return false;
    const c = form.id && comments().find((x) => x.id === form.id);
    return form.text.trim() !== was(c, 'text') || form.suggest.trim() !== was(c, 'suggest');
  }
  function openForm(f) {
    if (unsaved()) { ui.note('請先完成或取消目前這則意見。'); focusForm(); return; }
    form = Object.assign({ name: me.name, text: '', suggest: '' }, f);
    draft.form = form;
    selected = form.id || null;
    float.hidden = true;
    draw();
    if (!form.id) cards.scrollTop = 0;
    focusForm();
    goTo(form.id || null); // the panel may have risen over the words
  }
  function focusForm() {
    const box = cards.querySelector('.rv-form [name=' + (me.name || form.name ? 'text' : 'name') + ']');
    if (box) box.focus();
  }
  function closeForm() {
    form = null;
    draft.form = null;
    keep();
    draw();
  }
  function commentOn(at) {
    const node = text().nodes[at.index];
    const figure = at.length === 1 && !!node.el && !node.el.matches(ui.FORMULA);
    const length = Math.min(at.length, places.KEY_MAX);
    openForm({ figure, place: places.placeAt(text().text, at.index, length), quote: (figure ? ui.captionOf(node.el) : ui.wordsOf(text(), at.index, length)).slice(0, places.KEY_MAX) });
  }
  function add() {
    const words = form.text.trim();
    const suggest = form.suggest.trim();
    if (!words && !suggest) { ui.note('請先輸入意見。'); cards.querySelector('.rv-form [name=text]').focus(); return; }
    readDraft();
    const now = new Date().toISOString();
    const old = form.id && comments().find((c) => c.id === form.id);
    const c = old ? Object.assign({}, old, { edited: now, status: 'open' })
      : { id: newId('c-'), review: data.review.id, by: me.id, date: now, quote: form.quote, status: 'open', place: form.place };
    c.author = form.name.trim() || '未署名';
    c.text = words;
    if (suggest) c.suggest = suggest; else delete c.suggest;
    if (form.name.trim()) { me.name = form.name.trim(); store(ME, me); }
    draft.own[c.id] = c;
    draft.dirty = true;
    selected = c.id;
    const fresh = !form.id;
    closeForm();
    show(c.id);
    if (fresh) ui.note('已新增意見。');
  }
  function remove(id) {
    readDraft();
    const c = draft.own[id];
    const was = comments().find((x) => x.id === id);
    delete draft.own[id];
    const dirty = draft.dirty;
    draft.gone.push({ id, by: was.by, date: new Date().toISOString() });
    draft.dirty = true;
    if (selected === id) selected = null;
    keep();
    draw();
    ui.note('已刪除意見。', ['復原', () => {
      readDraft();
      draft.gone = draft.gone.filter((x) => x.id !== id);
      if (c) draft.own[id] = c;
      draft.dirty = dirty;
      keep();
      select(id);
    }]);
  }

  function select(id) { selected = id; draw(); show(id); }
  function show(id) { const c = cards.querySelector('[data-card="' + id + '"]'); if (c) c.scrollIntoView({ block: 'nearest' }); }
  const seenTo = () => (cards.offsetWidth < innerWidth ? innerHeight : cards.getBoundingClientRect().top); // where the panel below begins
  function goTo(id) {
    if (!marks.rectOf(id)) return;
    const r = marks.across(id);
    const box = { top: 56, bottom: seenTo() };
    const room = box.bottom - box.top;
    if (r.top < box.top || r.bottom > box.bottom) scrollBy({ top: r.top - box.top - Math.max(0, Math.min(room / 3, room - r.height - 8)), behavior: 'instant' });
  }

  ui.onePress('.rv-cards button, .rv-bar button, .rv-float, .rv-note button');

  // ── the document: a mark, a picture, a selection ──
  const PICTURE = '.mermaid, .graphviz, .drawio, [id^="WaveDrom_Display_"], .wavedrom-diagram, .inline-svg, img';
  function pictureAt(target) {
    const hit = target.closest && target.closest(PICTURE);
    if (!hit || !main.contains(hit) || hit.closest('a[href]')) return -1;
    return text().nodes.findIndex((n) => n.el && (n.el === hit || n.el.contains(hit)));
  }
  let zooming = false;
  main.addEventListener('click', (e) => {
    if (zooming || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.target.closest('button, a[href], input, summary')) return;
    if (document.body.hasAttribute('data-capture-mode')) return;
    const i = pictureAt(e.target);
    if (i >= 0) {
      e.preventDefault(); // the reader would open the lightbox
      const there = marks.ofFigure(text().nodes[i].el).filter(Boolean);
      if (!there.length) { commentOn({ index: i, length: 1 }); return; }
      select(there[(there.indexOf(selected) + 1) % there.length]);
      offer({ index: i, length: 1, picture: true }, text().nodes[i].el.getBoundingClientRect());
      return;
    }
    if (!getSelection().isCollapsed) return;
    const id = marks.at(e.clientX, e.clientY);
    if (id) select(id); else if (selected) { selected = null; draw(); }
  }, true);
  main.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.classList.contains('rv-hit')) { e.preventDefault(); e.target.click(); }
  });
  let hover = 0;
  main.addEventListener('pointermove', (e) => {
    if (hover || e.pointerType === 'touch' || e.buttons) return;
    hover = requestAnimationFrame(() => { hover = 0; main.style.cursor = marks.over(e.clientX, e.clientY) ? 'pointer' : ''; });
  });

  function offer(at, rect, over) { // below `rect`, or above `over` where there is no room
    picked = at;
    float.hidden = false;
    const low = seenTo() - float.offsetHeight - 8;
    const right = (cards.offsetWidth < innerWidth ? cards.getBoundingClientRect().left : innerWidth) - float.offsetWidth - 8;
    const above = (over || rect).top - float.offsetHeight - 8;
    float.style.top = (rect.bottom + 8 <= low || above < 52 ? Math.max(52, Math.min(rect.bottom + 8, low)) : above) + 'px';
    float.style.left = Math.max(8, Math.min(rect.left, right)) + 'px';
  }
  let pressed = false;
  let waiting = 0;
  function lookAtSelection() {
    const s = getSelection();
    const r = s.rangeCount && !s.isCollapsed ? s.getRangeAt(0) : null;
    if (!r || pressed || !r.intersectsNode(main) || document.body.hasAttribute('data-capture-mode') || document.body.hasAttribute('data-lightbox-open')) {
      // one offered for a picture stays until the next press
      if (!pressed && !(picked && picked.picture) && document.activeElement !== float) float.hidden = true;
      return;
    }
    const [from, to] = ui.within(text(), r);
    if (from === to) { float.hidden = true; return; }
    const rects = ui.rangeOf(text(), from, to - from).getClientRects();
    const last = rects[rects.length - 1];
    if (last && (last.bottom < 44 || rects[0].top > seenTo() - 8)) { float.hidden = true; return; } // scrolled away, or under the panel
    offer({ index: from, length: to - from }, last || r.getBoundingClientRect(), rects[0]);
  }
  const soon = () => { clearTimeout(waiting); waiting = setTimeout(lookAtSelection, 60); };
  document.addEventListener('selectionchange', soon);
  document.addEventListener('pointerdown', (e) => { if (e.pointerType === 'mouse' && e.target !== float) pressed = true; if (e.target !== float && getSelection().isCollapsed) float.hidden = true; }, true);
  document.addEventListener('pointerup', () => { pressed = false; soon(); }, true);
  document.addEventListener('pointercancel', () => { pressed = false; soon(); }, true);
  addEventListener('scroll', () => { if (!getSelection().isCollapsed) lookAtSelection(); else float.hidden = true; }, { passive: true });
  float.addEventListener('pointerdown', (e) => e.preventDefault()); // the selection stays
  float.addEventListener('click', () => {
    const at = picked;
    getSelection().removeAllRanges();
    commentOn(at);
  });
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Tab' && !e.shiftKey && !float.hidden && document.activeElement !== float && !cards.contains(document.activeElement)) { e.preventDefault(); float.focus(); return; }
    if (e.key === 'Escape' && !document.body.hasAttribute('data-lightbox-open')) {
      if (!float.hidden) { float.hidden = true; return; }
      if (form && !unsaved()) closeForm();
    }
  });

  cards.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const card = e.target.closest('.rv-card');
    const id = card && card.dataset.card;
    if (!b) {
      if (!id || !getSelection().isCollapsed) return;
      selected = id;
      draw();
      goTo(id);
      return;
    }
    const act = b.dataset.act;
    if (act === 'add') add();
    else if (act === 'cancel') closeForm();
    else if (act === 'zoom') zoom();
    else if (act === 'remove') remove(id);
    else if (act === 'edit') {
      const c = comments().find((x) => x.id === id);
      openForm({ id, figure: !!c.place && c.place.key === ui.OBJ && !c.suggest, place: c.place, quote: c.quote, name: c.author, text: c.text || '', suggest: c.suggest || '' });
    }
  });
  cards.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && e.target.classList.contains('rv-card') && e.target.dataset.card) { e.preventDefault(); const id = e.target.dataset.card; select(id); goTo(id); const c = cards.querySelector('[data-card="' + id + '"]'); if (c) c.focus(); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.closest('.rv-form')) { e.preventDefault(); if (!e.repeat) add(); }
  });
  function zoom() {
    const i = places.find(text().text, form.place);
    const el = i >= 0 && text().nodes[i].el;
    if (!el) return;
    zooming = true;
    (el.querySelector('svg, img') || el).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    zooming = false;
  }

  // ── 儲存意見 ──
  // The file as it was opened, with the comments in its data block: made from the
  // copy of the page that was taken before any script of it ran (lib/review-copy.js).
  function file() {
    const was = window.md2docReviewPage;
    const parts = JSON.parse(own('#md2doc-review-parts')[0].textContent);
    const out = Object.assign({}, data, { comments: comments() });
    // what was deleted may have been sent before: the author is told of it
    const gone = new Map([...(data.removed || []), ...draft.gone].map((r) => [r.id, r]));
    out.comments.forEach((c) => gone.delete(c.id));
    if (gone.size) out.removed = [...gone.values()]; else delete out.removed;
    const scripts = own('');
    const tail = parts.tail.map((p) => {
      if (typeof p === 'string') return p;
      const s = scripts[p];
      if (s !== dataEl) return s.outerHTML;
      const json = JSON.stringify(out).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
      return s.outerHTML.slice(0, s.outerHTML.indexOf('>') + 1) + json + '<' + '/script>';
    });
    return parts.open + was.head + parts.body + was.body + tail.join('');
  }
  function saveFile() {
    if (form) {
      if (unsaved()) { add(); if (form) return; } else closeForm();
    }
    const name = data.name + '（已審閱）.html';
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([file()], { type: 'text/html' }));
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    draft.dirty = false;
    keep();
    ui.note('已存成「' + name + '」，把這個檔案傳回給作者即可。');
  }
  save.addEventListener('click', saveFile);

  addEventListener('beforeunload', (e) => { if (draft.dirty || unsaved()) { e.preventDefault(); e.returnValue = ''; } });
  addEventListener('storage', (e) => { if (e.key === DRAFT) { const f = form; readDraft(); form = f; draft.form = f; draw(); } });
  // The page draws in its text later than this runs (search marks, a tab of a
  // drawing, a diagram drawn here): the marks follow.
  let again = 0;
  new MutationObserver(() => {
    page = null;
    found.clear();
    clearTimeout(again);
    again = setTimeout(() => { prepare(); drawMarks(); }, 60);
  }).observe(main, { childList: true, subtree: true, characterData: true });
  function prepare() { // a picture can be reached without a mouse
    for (const n of text().nodes) if (n.el && n.el.matches(PICTURE) && !n.el.closest('a[href]')) { n.el.classList.add('rv-hit'); if (!n.el.hasAttribute('tabindex')) n.el.tabIndex = 0; }
  }

  prepare();
  if (draft.form && draft.form.quote !== undefined && (draft.form.text || draft.form.suggest)) form = draft.form;
  draw();
  window.md2docReview = { file, comments }; // for the tests
})();
