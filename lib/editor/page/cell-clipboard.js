'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCellClipboard` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCellClipboard = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A table's cells on the clipboard: what copy and cut put there, what a paste
// into cells takes from it, and formatted words put at the caret.
//
// State read: currentBurst.
// State written: nothing.
// Gives: clipboardGrid, pasteGridIntoTable, insertInlineAtCaret.
function create(page) {
  const {
    pageState, pasteMd, cellRangeLib, cellRangeBurst, cellAtPoint, cellPointOf, clearCellRangeContents, clearCellRange, paintCellRange,
    allRowsOf, headerRowOf, bodyRowsOf, insertColumn, insertRow, armNewTableCells, ensureBurst, snapBurstIfActive, showNotice,
    placeCaretAtEnd, insertTextAtCaret, editSurfaceOf,
  } = page;

  // A cell's text with its <br>s as newlines — what TSV and a grid paste
  // mean by "the cell's content".
  function cellPlainText(el) {
    const clone = el.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('br'),
      (br) => br.parentNode.replaceChild(document.createTextNode('\n'), br));
    return clone.textContent.replace(/\n$/, '');
  }

  function cellRangeGrid() {
    const burst = cellRangeBurst();
    const rect = cellRangeLib.normalize(burst.cellRange.anchor, burst.cellRange.focus);
    const grid = [];
    for (let r = rect.top; r <= rect.bottom; r++) {
      const row = [];
      for (let c = rect.left; c <= rect.right; c++) {
        const cell = cellAtPoint(burst.editEl, { r: r, c: c });
        row.push(cell ? cellPlainText(cell) : '');
      }
      grid.push(row);
    }
    return grid;
  }

  function cellRangeHtml() {
    const burst = cellRangeBurst();
    const rect = cellRangeLib.normalize(burst.cellRange.anchor, burst.cellRange.focus);
    let html = '<table data-md2doc-cells="">';
    for (let r = rect.top; r <= rect.bottom; r++) {
      html += '<tr>';
      for (let c = rect.left; c <= rect.right; c++) {
        const cell = cellAtPoint(burst.editEl, { r: r, c: c });
        html += '<td>' + (cell ? cell.innerHTML : '') + '</td>';
      }
      html += '</tr>';
    }
    return html + '</table>';
  }

  const GRID_PASTE_TOO_BIG_MESSAGE = '貼上的表格太大（上限 500 列 × 50 欄）';

  // A clipboard is a GRID when its text holds a TAB or its HTML holds a
  // <table>. Anything else — including multi-line text — is not, and keeps
  // the single-cell paste. The TSV wins when both exist: Excel and Sheets
  // put both on the clipboard, and their HTML is pretty-printed (line breaks
  // and indentation inside cells) while their TSV is the cell values.
  // Cells of this editor come first: their HTML is the cells themselves. The grid
  // is of texts, or of what the cells hold for those.
  function clipboardGrid(dt, plainOnly) {
    const own = plainOnly ? null : ownCells(dt.getData('text/html') || '');
    if (own && own.length) return own;
    const text = dt.getData('text/plain');
    if (text && text.indexOf('\t') !== -1) return cellRangeLib.parseTsv(text);
    const html = dt.getData('text/html');
    if (!html || !/<table[\s>]/i.test(html)) return null;
    const grid = pasteMd.htmlTableGrid(html, htmlCellText);
    return grid && grid.length ? grid : null;
  }

  // An HTML cell's text as a browser would render it: runs of source
  // whitespace collapse to one space, <br> is a line break.
  function htmlCellText(cell) {
    const clone = cell.cloneNode(true);
    const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      n.data = n.data.replace(/[ \t\r\n]+/g, ' ');
    }
    Array.prototype.forEach.call(clone.querySelectorAll('br'),
      (br) => br.parentNode.replaceChild(document.createTextNode('\n'), br));
    return clone.textContent.split('\n').map((s) => s.trim()).join('\n').trim();
  }

  function setCellText(cell, text) {
    cell.textContent = '';
    if (text && text.nodeType) { cell.appendChild(text); return; }
    String(text).split('\n').forEach((part, i) => {
      if (i > 0) cell.appendChild(document.createElement('br'));
      if (part) cell.appendChild(document.createTextNode(part));
    });
  }

  // Fills the grid from the range's top-left (or the caret's cell), growing
  // the table first, as ONE burst-history step. The caret ends after the last
  // pasted cell's text, with nothing selected: the next key adds to it. False
  // when it could not land (no open burst on this table), so the caller falls
  // back to the single-cell paste instead of eating the paste.
  function pasteGridIntoTable(cellEl, grid) {
    const tableEl = cellEl.closest('table');
    const burst = pageState.currentBurst;
    if (!burst || burst.blockType !== 'table' || burst.editEl !== tableEl || !grid.length) return false;
    const width = grid.reduce((w, row) => Math.max(w, row.length), 0);
    if (grid.length > 500 || width > 50) { showNotice(GRID_PASTE_TOO_BIG_MESSAGE); return true; }
    const origin = burst.cellRange
      ? (() => { const rc = cellRangeLib.normalize(burst.cellRange.anchor, burst.cellRange.focus);
        return { r: rc.top, c: rc.left }; })()
      : cellPointOf(cellEl);
    if (!origin) return false;
    const rows = allRowsOf(tableEl);
    const need = cellRangeLib.growthNeeded(origin, grid, rows.length, rows[0].cells.length);
    snapBurstIfActive(tableEl, 'grid-paste-pre');
    for (let i = 0; i < need.addCols; i++) insertColumn(tableEl, headerRowOf(tableEl).cells.length - 1);
    for (let i = 0; i < need.addRows; i++) {
      const body = bodyRowsOf(tableEl);
      insertRow(tableEl, body.length ? body[body.length - 1] : null);
    }
    armNewTableCells(tableEl);
    const all = allRowsOf(tableEl);
    grid.forEach((row, i) => row.forEach((text, j) => {
      const target = all[origin.r + i] && all[origin.r + i].cells[origin.c + j];
      if (target) setCellText(target, text);
    }));
    clearCellRange();
    const last = all[origin.r + grid.length - 1].cells[origin.c + width - 1];
    last.focus({ preventScroll: true });
    placeCaretAtEnd(last);
    snapBurstIfActive(tableEl, 'grid-paste');
    return true;
  }

  // ── what a cell holds besides words ────────────────────────────────────
  // Rebuilt from a list of what a cell can hold, never moved over as it came: a
  // clipboard's HTML can be anybody's. A picture, a footnote mark and a formula
  // carry their own Markdown, which is what is written to the file.
  const MARK_AS = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', S: 'del', STRIKE: 'del', DEL: 'del', CODE: 'code' };
  const SAFE_LINK = /^(?:https?:|mailto:|tel:|[^:]*$)/i;
  const SAFE_SRC = /^(?:data:image\/|https?:|[^:]*$)/i;
  const attr = (el, name) => el.getAttribute(name) || '';
  function ownPiece(el) {
    const name = el.nodeName;
    if (name === 'IMG' && pasteMd.isOnePicture(attr(el, 'data-md2doc-img'))) {
      const img = document.createElement('img');
      if (SAFE_SRC.test(attr(el, 'src'))) img.setAttribute('src', attr(el, 'src'));
      ['alt', 'title', 'data-md2doc-img'].forEach((k) => { if (el.hasAttribute(k)) img.setAttribute(k, attr(el, k)); });
      return img;
    }
    const fn = name === 'SUP' && attr(el, 'data-md2doc-fn');
    if (fn && /^[^\s\[\]]+$/.test(fn)) {
      const sup = document.createElement('sup');
      sup.className = 'fn';
      sup.setAttribute('data-md2doc-fn', fn);
      sup.contentEditable = 'false';
      sup.textContent = el.textContent;
      return sup;
    }
    const math = name === 'SPAN' && attr(el, 'data-md2doc-math');
    if (math && /^\$[^\r\n]+\$$/.test(math)) {
      const chip = document.createElement('span');
      chip.className = 'ed-math';
      chip.setAttribute('data-md2doc-math', math);
      chip.contentEditable = 'false';
      chip.textContent = math;
      return chip;
    }
    return null;
  }
  function cleanInline(from) {
    const out = document.createDocumentFragment();
    (function read(node, into) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) into.appendChild(document.createTextNode(c.data.replace(/[ \t\r\n]+/g, ' ')));
        if (c.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(c.nodeName)) continue;
        const own = ownPiece(c);
        if (own) { into.appendChild(own); continue; }
        if (c.nodeName === 'BR') { into.appendChild(document.createElement('br')); continue; }
        let el = into;
        if (MARK_AS[c.nodeName]) el = document.createElement(MARK_AS[c.nodeName]);
        else if (c.nodeName === 'A' && attr(c, 'href') && SAFE_LINK.test(attr(c, 'href').trim())) {
          el = document.createElement('a');
          el.setAttribute('href', attr(c, 'href').trim());
          if (attr(c, 'title')) el.setAttribute('title', attr(c, 'title'));
        }
        read(c, el);
        if (el !== into && el.firstChild) into.appendChild(el);
      }
    })(from, out);
    return out;
  }
  const holdsMore = (node) => !!node.querySelector('strong, em, del, code, a[href], img, sup[data-md2doc-fn], span[data-md2doc-math]');

  // Formatted words at the caret. Inside code or a link they are words only, and a
  // mark the caret already stands in is not put in it a second time.
  function insertInlineAtCaret(html) {
    const frag = typeof html === 'string'
      ? cleanInline(new DOMParser().parseFromString(html, 'text/html').body) : html.cloneNode(true);
    const seam = '\uE000';
    insertTextAtCaret(seam);
    const r = window.getSelection().getRangeAt(0);
    const at = r.startContainer.nodeType === 3 ? r.startContainer : r.startContainer.childNodes[r.startOffset - 1];
    const surface = at && at.nodeType === 3 && at.data === seam ? editSurfaceOf(at) : null;
    if (!surface) return;
    let bare = false;
    for (let p = at.parentNode; p && p !== surface; p = p.parentNode) {
      if (/^(A|CODE)$/.test(p.nodeName)) bare = true;
      const same = MARK_AS[p.nodeName];
      if (same) Array.from(frag.querySelectorAll(same)).forEach((m) => { m.replaceWith(...m.childNodes); });
    }
    const put = bare ? document.createTextNode(frag.textContent) : frag;
    const last = bare ? put : frag.lastChild;
    if (last) { at.replaceWith(put); r.setStartAfter(last); } else { r.setStartBefore(at); at.remove(); }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // Cells copied on the edit page, as they are; null for any other clipboard.
  function ownCells(html) {
    if (!/data-md2doc-cells?\b/.test(html)) return null;
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const one = body.querySelector('[data-md2doc-cell]');
    if (one) return [[cleanInline(one)]];
    const table = body.querySelector('table[data-md2doc-cells]');
    return table && Array.from(table.rows, (tr) => Array.from(tr.cells, cleanInline));
  }

  // Part of one cell. The browser's own copy does for words; a picture, a mark or
  // a link in it goes along as what the cell holds.
  function copyFromCell(e) {
    const sel = window.getSelection();
    if (e.defaultPrevented || !e.clipboardData || !sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    const elOf = (n) => (n.nodeType === 1 ? n : n.parentElement);
    const cell = elOf(r.commonAncestorContainer).closest('.ed-wys-cell');
    if (!cell) return null;
    const box = document.createElement('span');
    box.setAttribute('data-md2doc-cell', '');
    let held = r.cloneContents();
    for (let p = elOf(r.commonAncestorContainer); p !== cell; p = p.parentElement) {
      const around = p.cloneNode(false);
      around.appendChild(held);
      held = around;
    }
    box.appendChild(held);
    if (!holdsMore(box)) return null;
    e.preventDefault();
    e.clipboardData.setData('text/plain', sel.toString());
    e.clipboardData.setData('text/html', box.outerHTML);
    return cell;
  }

  function copyRange(e) {
    e.preventDefault();
    e.clipboardData.setData('text/plain', cellRangeLib.toTsv(cellRangeGrid()));
    e.clipboardData.setData('text/html', cellRangeHtml());
  }
  document.addEventListener('copy', (e) => {
    if (cellRangeBurst() && e.clipboardData) copyRange(e); else copyFromCell(e);
  });

  document.addEventListener('cut', (e) => {
    if (cellRangeBurst() && e.clipboardData) {
      copyRange(e);
      clearCellRangeContents('range-cut');
      paintCellRange();
      return;
    }
    const cell = copyFromCell(e);
    if (!cell) return;
    ensureBurst(cell);
    snapBurstIfActive(cell.closest('table'), 'cut-pre');
    document.execCommand('delete');
    snapBurstIfActive(cell.closest('table'), 'cut');
  });

  return {
    clipboardGrid, pasteGridIntoTable, insertInlineAtCaret,
  };
}

return { create };

});
