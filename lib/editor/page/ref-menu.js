'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageRefMenu` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageRefMenu = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The list of figures, tables and sections a typed "@" (or 交叉引用 in the "/" menu)
// opens: ↑↓ and Enter put a link to one at the caret. While it is open it is
// `slashMenu` in client.js, with its own refresh() and keydown(), so whatever closes
// the "/" menu (Esc, a scroll, a render, the focus going) closes this one too.
//
// Document: lines.
// State read: slashComposing.
// State written: slashMenu.
// Gives: open, wire.
function create(page) {
  const {
    pageState, docState, numbers, showUnexpectedFailure, selectionSnapshotIn, slashSurfaceText, editSurfaceOf,
    pointInSurface, insertInlineAtCaret, positionSlashMenu, closeSlashMenu, snapBurstIfActive, syncEmptyMark,
  } = page;
  const numbering = window.md2docNumbering;
  // An e-mail address, @(posedge clk) and a@b are not one.
  const TRIGGER = /(?:^|[^A-Za-z0-9_.@])@([^\s@(]*)$/;
  const GROUPS = [['fig', '圖'], ['tab', '表'], ['sec', '章節']];
  const EMPTY_TEXT = '沒有可以引用的圖、表或章節';
  let left = null; // { surface, at }: the @ whose list Esc closed

  // Where references are written: text, not a heading, code or a link.
  function surfaceAt(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    const surface = el && el.closest('.ed-block') ? editSurfaceOf(node) : null;
    if (!surface || !surface.isContentEditable || el.closest('code, a, pre')) return null;
    return surface.closest('h1, h2, h3, h4, h5, h6') ? null : surface;
  }
  // Code and a formula still being typed: `a @, $\alpha @ ($5 is a price).
  const inOpenMark = (text) => (text.match(/`/g) || []).length % 2 === 1 || /(?:^|[^\\$])\$(?![\d\s$])[^$]*$/.test(text);

  // The text in front of the caret in its own paragraph (a quote holds several), a line break as one.
  function lineBefore(surface, sel) {
    const el = sel.focusNode.nodeType === 1 ? sel.focusNode : sel.focusNode.parentElement;
    const own = el.closest('p, li, td, th');
    const range = document.createRange();
    range.setStart(own && surface.contains(own) ? own : surface, 0);
    range.setEnd(sel.focusNode, sel.focusOffset);
    const part = range.cloneContents();
    part.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
    return part.textContent;
  }
  // { surface, at, end, query } of the @ the caret is behind, or null.
  function typedAt() {
    const sel = window.getSelection();
    const surface = sel.rangeCount && sel.isCollapsed ? surfaceAt(sel.focusNode) : null;
    const snap = surface && selectionSnapshotIn(surface);
    if (!snap || snap.focus === null) return null;
    const before = lineBefore(surface, sel);
    const m = TRIGGER.exec(before);
    if (!m || inOpenMark(before.slice(0, before.length - m[1].length - 1))) return null;
    return { surface, at: snap.focus - m[1].length - 1, end: snap.focus, query: m[1] };
  }

  const bare = (s) => s.replace(/\s/g, '').toLowerCase();
  let all = []; // the targets of `allOf`
  let allOf = null;
  function matching(query) {
    if (allOf !== docState.lines) { allOf = docState.lines; all = numbering.targets(allOf); }
    const q = bare(query);
    return GROUPS.flatMap(([kind]) => all.filter((t) => t.kind === kind && bare(t.label + t.title).includes(q)));
  }

  function draw(m) {
    m.el.textContent = '';
    if (!m.items.length) {
      const p = document.createElement('div');
      p.className = 'ed-slash-empty';
      p.textContent = EMPTY_TEXT;
      m.el.appendChild(p);
    }
    for (const [kind, name] of GROUPS) {
      const own = m.items.filter((t) => t.kind === kind);
      if (!own.length) continue;
      const head = document.createElement('div');
      head.className = 'ed-slash-group';
      head.textContent = name;
      m.el.appendChild(head);
      for (const t of own) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'ed-slash-item ed-ref-item';
        b.setAttribute('role', 'option');
        b.setAttribute('tabindex', '-1');
        const label = document.createElement('b');
        label.textContent = t.label;
        b.appendChild(label);
        if (t.title !== t.label) {
          const title = document.createElement('span');
          title.textContent = t.title;
          b.appendChild(title);
        }
        m.el.appendChild(b);
      }
    }
    mark(m);
  }
  const rowsOf = (m) => Array.from(m.el.querySelectorAll('.ed-ref-item'));
  function mark(m) {
    rowsOf(m).forEach((b, i) => {
      b.toggleAttribute('data-ed-slash-cursor', i === m.cursor);
      if (i === m.cursor) { b.setAttribute('aria-selected', 'true'); b.scrollIntoView({ block: 'nearest' }); } else b.removeAttribute('aria-selected');
    });
  }

  // `asked`: from the "/" menu, which says so when there is nothing to refer to.
  function look(asked) {
    const now = typedAt();
    let m = pageState.slashMenu;
    if (m && !m.refs) return;
    if (left && (!now || now.surface !== left.surface || now.at !== left.at)) left = null;
    const wanted = now && !left ? now : null;
    if (m && (!wanted || m.surface !== wanted.surface || m.slashOffset !== wanted.at)) { closeSlashMenu(); m = null; }
    if (!wanted) return;
    const items = matching(wanted.query);
    const says = (asked || (m && m.asked)) && !wanted.query;
    if (!items.length && !says) { closeSlashMenu(); return; }
    if (!m) {
      const el = document.createElement('div');
      el.className = 'ed-slash-menu ed-ref-menu';
      el.setAttribute('role', 'listbox');
      el.setAttribute('aria-label', '交叉引用');
      el.addEventListener('mousedown', (e) => { e.preventDefault(); });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('.ed-ref-item');
        if (b && pageState.slashMenu === m) { e.preventDefault(); pick(m, rowsOf(m).indexOf(b)); }
      });
      m = { el, refs: true, asked, surface: wanted.surface, slashOffset: wanted.at, top: wanted.surface.getBoundingClientRect().top, refresh, keydown };
      pageState.slashMenu = m;
      document.body.appendChild(el);
    }
    if (m.query !== wanted.query || m.of !== allOf) {
      Object.assign(m, { query: wanted.query, of: allOf, items, cursor: 0 });
      draw(m);
    }
    m.end = wanted.end;
    positionSlashMenu();
  }
  function refresh() { look(false); }

  function keydown(e) {
    const m = pageState.slashMenu;
    if (e.shiftKey) { if (e.key === 'Enter') closeSlashMenu(); return false; }
    const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
    if (!step && e.key !== 'Enter' && e.key !== 'Tab') return false;
    look(false); // what is typed and not read yet
    if (pageState.slashMenu !== m || !m.items.length) { closeSlashMenu(); return false; }
    e.preventDefault();
    if (step) { m.cursor = (m.cursor + step + m.items.length) % m.items.length; mark(m); } else pick(m, m.cursor);
    return true;
  }

  // Right before the character at `offset`: the offset alone is also the end of the line above it.
  function before(surface, offset) {
    const [node, at] = pointInSurface(surface, offset + 1);
    return node.nodeType === 3 && at > 0 ? [node, at - 1] : pointInSurface(surface, offset);
  }
  // The link takes the place of "@…". Its target's anchor is written with the
  // text (numbers.follow), so a link that is never written leaves none.
  function pick(m, i) {
    const t = m.items[i];
    closeSlashMenu();
    if (!t || !m.surface.isConnected) return;
    try {
      const a = document.createElement('a');
      a.setAttribute('href', '#' + numbers.idFor(t));
      a.textContent = t.label;
      const range = document.createRange();
      range.setStart(...before(m.surface, m.slashOffset));
      range.setEnd(...pointInSurface(m.surface, m.end));
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      snapBurstIfActive(m.surface, 'slash-pre');
      const box = document.createDocumentFragment();
      box.appendChild(a);
      insertInlineAtCaret(box);
      snapBurstIfActive(m.surface, 'slash');
      syncEmptyMark(m.surface);
    } catch (err) { showUnexpectedFailure(err); }
  }

  // From the "/" menu: `@` in place of what was typed for it, and the list.
  function open(surface, from, to) {
    const range = document.createRange();
    range.setStart(...(to > from ? before(surface, from) : pointInSurface(surface, from)));
    range.setEnd(...pointInSurface(surface, to));
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    snapBurstIfActive(surface, 'slash-pre');
    const said = slashSurfaceText(surface).slice(0, from);
    // Not an address: `見@` opens it, `see@` does not.
    insertInlineAtCaret(document.createRange().createContextualFragment(/[A-Za-z0-9_.@]$/.test(said) ? ' @' : '@'));
    snapBurstIfActive(surface, 'slash');
    syncEmptyMark(surface);
    left = null;
    look(true);
  }

  function wire() {
    // Esc closes the list (client.js), and it stays closed for that @.
    window.addEventListener('keydown', (e) => {
      const m = pageState.slashMenu;
      if (e.key === 'Escape' && !e.isComposing && m && m.refs) left = { surface: m.surface, at: m.slashOffset };
    }, true);
    document.addEventListener('input', (e) => {
      if (!pageState.slashComposing && !e.isComposing) look(false);
    });
    document.addEventListener('compositionend', () => {
      setTimeout(() => { if (!pageState.slashComposing) look(false); }, 0);
    }, true);
    window.addEventListener('resize', () => { if (pageState.slashMenu && pageState.slashMenu.refs) closeSlashMenu(); });
  }

  return {
    open, wire,
  };
}

return { create };

});
