'use strict';
/* What the review copy (lib/review-tool.js) and the edit page's 處理意見
   (lib/editor/page/review-panel.js) have in common: the text of a page with the
   node of every character, the marks, and a card. Inlined in both as
   window.md2docReviewUi, so it must never contain a closing script tag.
   Everything a comment holds is written with textContent, never as markup.
   Notes: docs/claude/review.md. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./review-place.js'));
  else root.md2docReviewUi = factory(root.md2docReviewPlace);
})(typeof self !== 'undefined' ? self : this, function (places) {

  const OBJ = places.OBJ;
  const SPACE = /[\s\u200B\u200C\u200D\u2060\uFEFF\u00AD]/;
  // A picture, a diagram or a formula: one character of the text.
  const DRAWING = '.mermaid, .graphviz, .drawio, [id^="WaveDrom_Display_"], .wavedrom-diagram, .katex-display, .katex, .katex-error, .inline-svg, svg, img';
  const FORMULA = '.katex-display, .katex, .katex-error';
  // Not the document's words: the page's own controls, a callout's label, a
  // footnote's number. lib/review-text.js leaves the same out.
  const CHROME = 'button, input, textarea, select, script, style, template, .heading-anchor, .callout > .t, sup.fn, .fn-back, .fn-def-n, ' +
    '.footnotes > b, .ptoc, .drawio-sheetbar, [data-ed-transient], ' +
    // the edit page's boxes, but for those that hold the document's words
    ':is(div, span, label, form)[class^="ed-"]:not(.ed-block, .ed-wys-armed, .ed-math, .ed-quote-body, .ed-qcode, .ed-li-text, .ed-front-matter, .ed-fm-row)';
  const BLOCK = /^(?:P|DIV|LI|UL|OL|DL|DT|DD|TABLE|TR|TD|TH|H[1-6]|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|SECTION|BR|HR|DETAILS|SUMMARY)$/;

  // ── the text of a page ──
  // { text, nodes }: nodes[i] is { node, offset } for a letter, { el } for a
  // drawing; `gap` when white space or the start of a block stands before it.
  function readPage(root) {
    let text = '';
    let gap = false;
    const nodes = [];
    (function walk(el) {
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) {
          const s = n.nodeValue;
          for (let i = 0; i < s.length; i++) {
            if (SPACE.test(s[i])) { gap = true; continue; }
            text += s[i];
            nodes.push({ node: n, offset: i, gap });
            gap = false;
          }
        } else if (n.nodeType === 1) {
          if (n.matches(CHROME)) continue;
          const block = BLOCK.test(n.tagName);
          if (block) gap = true;
          if (n.matches(DRAWING)) { text += OBJ; nodes.push({ el: n, gap }); gap = false; } else walk(n);
          if (block) gap = true;
        }
      }
    })(root);
    return { text, nodes };
  }

  const childIndex = (el) => Array.prototype.indexOf.call(el.parentNode.childNodes, el);
  function rangeOf(page, i, length) {
    const r = document.createRange();
    const a = page.nodes[i];
    const b = page.nodes[i + length - 1];
    if (a.el) r.setStartBefore(a.el); else r.setStart(a.node, a.offset);
    if (b.el) r.setEndAfter(b.el); else r.setEnd(b.node, b.offset + 1);
    return r;
  }
  // The characters a range covers, a drawing it touches included: [from, to).
  function within(page, range) {
    const side = (n, end) => (n.el ? range.comparePoint(n.el.parentNode, childIndex(n.el) + end) : range.comparePoint(n.node, n.offset + end));
    const first = (test) => { // the first character that passes; those after it do too
      let lo = 0;
      let hi = page.nodes.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (test(page.nodes[mid])) hi = mid; else lo = mid + 1; }
      return lo;
    };
    const after = (n) => n.el ? range.comparePoint(n.el.parentNode, childIndex(n.el) + 1) >= 0 && !endsAt(range.startContainer, range.startOffset, n.el) : side(n, 0) >= 0;
    const from = first(after);
    const to = first((n) => (n.el ? side(n, 0) > 0 || startsAt(range.endContainer, range.endOffset, n.el) : side(n, 0) > 0 || side(n, 1) > 0));
    return [from, Math.max(from, to)];
  }
  const endsAt = (node, offset, el) => node === el.parentNode && offset === childIndex(el) + 1;
  const startsAt = (node, offset, el) => node === el.parentNode && offset === childIndex(el);

  // The words as a person reads them.
  function wordsOf(page, i, length) {
    let out = '';
    for (let k = i; k < i + length && out.length < places.KEY_MAX; k++) {
      const n = page.nodes[k];
      if (n.gap && k > i) out += ' ';
      out += n.el ? nameOf(n.el) : page.text[k];
    }
    return out;
  }
  function nameOf(el) {
    if (el.matches(FORMULA)) {
      const tex = el.querySelector('annotation');
      const t = (tex || el).textContent.trim();
      return t.length <= 20 && !t.includes('\\') ? t : '公式';
    }
    return '圖';
  }
  // What a picture is called in its card: its caption, or 「圖」.
  function captionOf(el) {
    const figure = el.closest('figure');
    const own = figure && figure.querySelector('figcaption');
    if (own) return own.textContent.trim();
    let b = el;
    while (b.parentElement && b.parentElement.children.length === 1 && !b.parentElement.matches('.content')) b = b.parentElement;
    if (b.parentElement && b.parentElement.matches('p')) b = b.parentElement;
    const near = [b.nextElementSibling, b.parentElement && b.parentElement.nextElementSibling, b.previousElementSibling];
    for (const n of near) {
      const c = n && (n.matches('.md-caption, .md-figcaption, .ed-figcaption') ? n : n.querySelector(':scope > .md-caption, :scope > .md-figcaption'));
      if (c && /^圖|^Fig/i.test(c.textContent.trim())) return c.textContent.trim();
    }
    return '圖';
  }

  // ── the marks ──
  // marksOn(showFigure) -> { paint(page, list), at(x, y), over(x, y) }; list: [{ id, index, length, on }].
  function marksOn(showFigure) {
    const can = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight === 'function';
    let drawn = [];  // { id, range } or { id, el }
    let byNode = new Map();
    function paint(page, list) {
      drawn = [];
      byNode = new Map();
      const sets = { 'rv-mark': [], 'rv-on': [] };
      const figures = [];
      for (const m of list) {
        // a formula on its own line gets a box too: marked sign by sign it is hard to read
        if (m.length === 1 && page.nodes[m.index].el && (!page.nodes[m.index].el.matches(FORMULA) || page.nodes[m.index].el.matches('.katex-display'))) {
          const el = page.nodes[m.index].el;
          drawn.push({ id: m.id, el, length: 1 });
          figures.push(el);
          continue;
        }
        const range = rangeOf(page, m.index, m.length);
        const one = { id: m.id, range, length: m.length };
        drawn.push(one);
        for (let k = m.index, last = null; k < m.index + m.length; k++) {
          const n = page.nodes[k].node || page.nodes[k].el;
          if (n === last) continue;
          last = n;
          if (!byNode.has(n)) byNode.set(n, []);
          byNode.get(n).push(one);
        }
        sets[m.on ? 'rv-on' : 'rv-mark'].push(range);
      }
      ranges = sets;
      show(!paper.matches);
      showFigure(figures);
    }
    // Not on paper. The style sheet says so too, but WebKit keeps a highlight's
    // look when the medium changes.
    let ranges = {};
    function show(on) {
      if (!can) return;
      for (const name of Object.keys(ranges)) {
        if (!on || !ranges[name].length) { CSS.highlights.delete(name); continue; }
        const h = new Highlight(...ranges[name]);
        h.priority = name === 'rv-on' ? 2 : 1;
        CSS.highlights.set(name, h);
      }
    }
    const paper = matchMedia('print');
    paper.addEventListener('change', () => show(!paper.matches));
    addEventListener('beforeprint', () => show(false));
    addEventListener('afterprint', () => show(true));
    const inside = (r, x, y) => Array.prototype.some.call(r.getClientRects(), (b) => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
    // the shortest mark under a point of the window
    function pick(list, x, y) {
      const hit = list.filter((d) => inside(d.range, x, y)).sort((a, b) => a.length - b.length)[0];
      return hit ? hit.id : null;
    }
    function at(x, y) {
      const id = pick(drawn.filter((d) => d.range), x, y);
      const box = id ? null : drawn.find((d) => d.el && d.el.matches(FORMULA) && inside(d.el, x, y));
      return box ? box.id : id;
    }
    function over(x, y) { // the same for every move of the pointer: asks the browser for the letter first
      const p = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
      const node = p ? p.offsetNode : document.caretRangeFromPoint ? (document.caretRangeFromPoint(x, y) || {}).startContainer : null;
      return node && byNode.has(node) ? pick(byNode.get(node), x, y) : null;
    }
    const ofFigure = (el) => drawn.filter((d) => d.el === el).map((d) => d.id);
    const rectOf = (id) => { const d = drawn.find((x) => x.id === id); return d ? (d.el || d.range).getBoundingClientRect() : null; };
    // Scrolls what scrolls sideways around it (a wide table, a wide diagram) till it
    // shows, beside the column that stays put. -> where it is then
    function across(id) {
      const d = drawn.find((x) => x.id === id);
      let e = d.el ? d.el.parentElement : d.range.startContainer.parentElement;
      for (; e && e !== document.body; e = e.parentElement) {
        if (e.scrollWidth <= e.clientWidth || !/auto|scroll/.test(getComputedStyle(e).overflowX)) continue;
        const r = rectOf(id);
        const box = e.getBoundingClientRect();
        const still = e.querySelector('th:first-child, td:first-child');
        const left = box.left + (still && getComputedStyle(still).position === 'sticky' ? Math.min(still.offsetWidth, e.clientWidth / 2) : 0) + 8;
        const right = box.left + e.clientWidth - 8;
        if (r.left < left || r.right > right) e.scrollLeft += r.left - left - Math.max(0, (right - left - r.width) / 2);
      }
      return rectOf(id);
    }
    return { paint, at, over, ofFigure, rectOf, across };
  }

  // ── a card ──
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }
  function button(text, act, primary) {
    const b = el('button', primary ? 'rv-pri' : '', text);
    b.type = 'button';
    b.dataset.act = act;
    return b;
  }
  const day = (d) => { const t = new Date(d); return d && !isNaN(t) ? t.toLocaleString() : ''; };

  // card(c, { selected, gone, you, buttons }): `you`: what the author's own replies
  // are signed with; `buttons`: [text, act, primary]; `below`: nodes put in their place.
  function card(c, o) {
    const e = el('div', 'rv-card' + (o.selected ? ' rv-sel' : '') + (c.status === 'done' ? ' rv-done' : ''));
    e.dataset.card = c.id;
    e.tabIndex = 0;
    const who = el('b', '', c.author);
    if (c.date) who.title = day(c.edited || c.date);
    e.append(who);
    if (c.status === 'done') e.append(' ', el('span', 'rv-mut', '已完成'));
    if (c.quote) e.append(el('q', '', c.quote));
    if (c.withdrawn) e.append(el('span', 'rv-mut rv-gone', '審閱者已撤回'));
    if (o.gone) e.append(el('span', 'rv-mut rv-gone', '原文已修改'));
    if (c.text) e.append(el('p', '', c.text));
    if (c.suggest) {
      const p = el('p', 'rv-sg');
      p.append(el('span', 'rv-mut', '建議改成：'), c.suggest);
      e.append(p);
    }
    for (const r of c.replies || []) {
      const p = el('p', 'rv-reply');
      p.append(el('b', '', o.you + '：'), r.text);
      e.append(p);
    }
    if (o.below) e.append(...o.below);
    else if (o.buttons && o.buttons.length) {
      const row = el('div', 'rv-row');
      for (const b of o.buttons) row.append(button(...b));
      e.append(row);
    }
    return e;
  }
  // field('意見', 'text', value, { line, input }) -> label with its box
  function field(label, name, value, o) {
    const l = el('label', '', label);
    const box = el(o && o.input ? 'input' : 'textarea', o && o.line ? 'rv-line' : '');
    if (o && o.line) box.rows = 1;
    box.name = name;
    box.value = value || '';
    l.append(box);
    return l;
  }

  // A double press, or a key held down, is one press: the cards move after the first,
  // and the second would land on the next one. `ours`: the buttons this is about.
  function onePress(ours) {
    let last = null;
    addEventListener('click', (e) => {
      if (!e.detail) return; // by a key, or by a script
      if (last && e.timeStamp - last.at < 500 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 8) {
        last.at = e.timeStamp;
        e.preventDefault();
        e.stopImmediatePropagation();
        return;
      }
      last = e.target.closest && e.target.closest(ours) ? { at: e.timeStamp, x: e.clientX, y: e.clientY } : null;
    }, true);
    addEventListener('keydown', (e) => {
      if (e.repeat && (e.key === 'Enter' || e.key === ' ') && e.target.matches && e.target.matches(ours + ', .rv-card')) { e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
  }

  // ── a note at the foot of the window, gone after a while ──
  let noteEl = null;
  let noteTimer = 0;
  function note(text, action) {
    if (!noteEl) {
      noteEl = el('div', 'rv-note');
      noteEl.setAttribute('role', 'status');
      document.body.append(noteEl);
    }
    noteEl.replaceChildren(el('span', '', text));
    if (action) {
      const b = button(action[0], '');
      b.addEventListener('click', () => { noteEl.hidden = true; action[1](); });
      noteEl.append(b);
    }
    noteEl.hidden = false;
    clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { noteEl.hidden = true; }, 6000);
  }

  return { readPage, rangeOf, within, wordsOf, captionOf, marksOn, el, button, card, field, note, onePress, DRAWING, FORMULA, CHROME, OBJ };
});
