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
// State read: blockSelection, currentBurst.
// State written: nothing.
// Gives: clipboardGrid, pasteGridIntoTable, insertInlineAtCaret, cleanInline, ownLine.
function create(page) {
  const {
    copyKey, pageState, pasteMd, keepMd, cellRangeLib, cellRangeBurst, cellAtPoint, cellPointOf, clearCellRangeContents, clearCellRange, paintCellRange,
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
    let html = '<table data-md2doc-cells="" data-md2doc-key="' + copyKey + '">';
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
  // carry their own Markdown, which is what is written to the file: taken as it is
  // from this page's own copy (`mine`: it has the key), and each only when it reads
  // as one picture, one mark, one formula. From anywhere else a picture is written
  // anew from its path and words.
  const MARK_AS = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', S: 'del', STRIKE: 'del', DEL: 'del', CODE: 'code' };
  const RUNS = /^(?:javascript|vbscript|data):/i;
  const safeLink = (href, mine) => (mine ? !RUNS.test(href.replace(/[\x00-\x20]/g, '')) : /^(?:https?:|mailto:|tel:|[^:\/?#]*(?:[\/?#]|$))/i.test(href));
  const attr = (el, name) => el.getAttribute(name) || '';
  function pictureFromElsewhere(el) {
    const anew = pasteMd.pictureAnew(attr(el, 'data-md2doc-img'));
    if (!anew && !/^https?:/i.test(attr(el, 'src'))) return document.createTextNode(attr(el, 'alt'));
    const img = document.createElement('img');
    if (pasteMd.safeSrc(attr(el, 'src'))) img.setAttribute('src', attr(el, 'src'));
    const said = anew || pasteMd.pictureAnew(pasteMd.htmlToMarkdown(img.outerHTML).trim());
    if (!said) return document.createTextNode(attr(el, 'alt'));
    img.setAttribute('alt', said.alt || attr(el, 'alt'));
    img.setAttribute('data-md2doc-img', said.md);
    return img;
  }
  function ownPiece(el, mine) {
    const name = el.nodeName;
    if (name === 'IMG' && !mine && el.hasAttribute('data-md2doc-img')) return pictureFromElsewhere(el);
    if (name === 'IMG' && pasteMd.isOnePicture(attr(el, 'data-md2doc-img'))) {
      const img = document.createElement('img');
      if (pasteMd.safeSrc(attr(el, 'src'))) img.setAttribute('src', attr(el, 'src'));
      ['alt', 'title', 'data-md2doc-img'].forEach((k) => { if (el.hasAttribute(k)) img.setAttribute(k, attr(el, k)); });
      return img;
    }
    const fn = mine && name === 'SUP' && attr(el, 'data-md2doc-fn');
    if (fn && /^[^\s\[\]]+$/.test(fn)) {
      const sup = document.createElement('sup');
      sup.className = 'fn';
      sup.setAttribute('data-md2doc-fn', fn);
      sup.contentEditable = 'false';
      sup.textContent = el.textContent;
      return sup;
    }
    const math = name === 'SPAN' && attr(el, 'data-md2doc-math');
    // From elsewhere: a formula when nothing in it could be HTML, else its words.
    if (math && !(keepMd.readsAsFormula(math) && (mine || !/[<>&`]/.test(math)))) return document.createTextNode(math);
    if (math) {
      const chip = document.createElement('span');
      chip.className = 'ed-math';
      chip.setAttribute('data-md2doc-math', math);
      chip.contentEditable = 'false';
      chip.textContent = math;
      return chip;
    }
    return null;
  }
  function cleanInline(from, mine) {
    const out = document.createDocumentFragment();
    (function read(node, into) {
      for (let c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) into.appendChild(document.createTextNode(c.data.replace(/[ \t\r\n]+/g, ' ')));
        if (c.nodeType !== 1 || /^(SCRIPT|STYLE|TEMPLATE)$/.test(c.nodeName)) continue;
        const own = ownPiece(c, mine);
        if (own) { into.appendChild(own); continue; }
        if (c.nodeName === 'BR') { into.appendChild(document.createElement('br')); continue; }
        let el = into;
        if (/^SU[BP]$/.test(c.nodeName) && !c.hasAttribute('data-md2doc-fn') && !c.classList.contains('fn')) {
          // From elsewhere: `~x~` / `^x^`, which is written as the tag where that cannot be.
          el = document.createElement(c.nodeName);
          if (!mine || c.hasAttribute('data-md2doc-mark')) el.setAttribute('data-md2doc-mark', c.nodeName === 'SUB' ? '~' : '^');
        } else if (MARK_AS[c.nodeName]) el = document.createElement(MARK_AS[c.nodeName]);
        else if (c.nodeName === 'A' && attr(c, 'href') && safeLink(attr(c, 'href').trim(), mine)) {
          el = document.createElement('a');
          // A space or a bracket would end the address where it is written.
          el.setAttribute('href', attr(c, 'href').trim().replace(/[\s()<>\\]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')));
          if (attr(c, 'title')) el.setAttribute('title', mine ? attr(c, 'title') : attr(c, 'title').replace(/[<>`$\\]/g, ''));
        }
        read(c, el);
        if (el !== into && el.firstChild) into.appendChild(el);
      }
    })(from, out);
    return out;
  }
  const holdsMore = (node) => !!node.querySelector('strong, em, del, code, a[href], img, sub, sup, span[data-md2doc-math]');

  // The other half of a bold word or a link, put back beside the one it was cut from, is
  // one word in bold and one link again. `r` starts after `last`, and stays there.
  function joinAlike(r, first, last) {
    const beside = (n, way) => { let x = n[way]; while (x && x.nodeType === 3 && x.data === '') x = x[way]; return x; };
    const alike = (a, b) => !!a && !!b && /^(STRONG|EM|DEL|CODE|A)$/.test(a.nodeName) && a.cloneNode(false).isEqualNode(b.cloneNode(false));
    const before = beside(first, 'previousSibling');
    if (alike(before, first)) {
      before.append(...first.childNodes);
      if (first === last) { last = before; r.setStart(before, before.childNodes.length); }
      first.remove();
    }
    const after = beside(last, 'nextSibling');
    if (alike(last, after)) {
      r.setStart(last, last.childNodes.length);
      last.append(...after.childNodes);
      after.remove();
    }
  }

  // Formatted words at the caret. Inside code or a link they are words only, and a
  // mark the caret already stands in is not put in it a second time.
  function insertInlineAtCaret(html, mine) {
    const frag = typeof html === 'string'
      ? cleanInline(new DOMParser().parseFromString(html, 'text/html').body, mine) : html.cloneNode(true);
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
    const first = bare ? put : frag.firstChild;
    if (last) {
      at.replaceWith(put);
      r.setStartAfter(last);
      if (!bare) joinAlike(r, first, last);
    } else { r.setStartBefore(at); at.remove(); }
    r.collapse(true);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }

  // Part of one paragraph, item or heading, copied on this page: the nodes themselves
  // are kept here, so a paste puts back what was cut, with every spelling it carries. The
  // clipboard has them too, for other programs. Plain words are left to the browser.
  let keptLine = null;   // { id, nodes, heading }
  const BLOCK = 'p, li, ul, ol, div, pre, blockquote, table, details, hr, h1, h2, h3, h4, h5, h6';
  function copyLine(e) {
    const sel = window.getSelection();
    if (e.defaultPrevented || !e.clipboardData || pageState.blockSelection || !sel.rangeCount || sel.isCollapsed) return null;
    const r = sel.getRangeAt(0);
    const elOf = (n) => (n.nodeType === 1 ? n : n.parentElement);
    const surface = elOf(r.commonAncestorContainer).closest('.ed-wys-armed');
    if (!surface || surface.querySelector('.ed-wys-cell')) return null;
    let held = r.cloneContents();
    for (let p = elOf(r.commonAncestorContainer); p !== surface; p = p.parentElement) {
      if (p.matches(BLOCK)) break; // a quote's paragraph
      const around = p.cloneNode(false);
      around.appendChild(held);
      held = around;
    }
    const nodes = document.createDocumentFragment();
    nodes.appendChild(held);
    while (nodes.children.length === 1 && nodes.firstElementChild.matches('p') &&
      !Array.from(nodes.childNodes).some((n) => n.nodeType === 3 && n.data.trim())) nodes.firstElementChild.replaceWith(...nodes.firstElementChild.childNodes);
    const words = surface.textContent.trim();
    const heading = /^H[1-6]$/.test(surface.nodeName) && words !== '' && nodes.textContent.trim() === words;
    if (nodes.querySelector(BLOCK) || (!heading && !nodes.children.length)) return null;
    keptLine = { id: copyKey + '.' + (keptLine ? Number(keptLine.id.split('.')[1]) + 1 : 1), nodes, heading };
    const box = document.createElement(heading ? surface.nodeName : 'span');
    box.setAttribute('data-md2doc-line', keptLine.id);
    box.setAttribute('data-md2doc-key', copyKey);
    box.appendChild(nodes.cloneNode(true));
    e.preventDefault();
    e.clipboardData.setData('text/plain', sel.toString());
    e.clipboardData.setData('text/html', box.outerHTML);
    return surface;
  }
  // The line of that copy in the clipboard's HTML: { nodes, heading }, or null.
  function ownLine(html) {
    const said = /<[^>]*\sdata-md2doc-line="([^"]*)"/.exec(html || '');
    return said && keptLine && said[1] === keptLine.id ? keptLine : null;
  }

  // Cells copied on the edit page, as they are; null for any other clipboard.
  function ownCells(html) {
    if (!/data-md2doc-cells?\b/.test(html)) return null;
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    const one = body.querySelector('[data-md2doc-cell]');
    const mine = pasteMd.isOwnCopy(html, copyKey);
    if (one) return [[cleanInline(one, mine)]];
    const table = body.querySelector('table[data-md2doc-cells]');
    return table && Array.from(table.rows, (tr) => Array.from(tr.cells, (td) => cleanInline(td, mine)));
  }

  // The selection, cut. By the browser where it leaves nothing, or a space at an edge of
  // the text, which it keeps in sight. Between words WebKit adds a space of its own, and
  // both leave the caret inside the bold or the link that began in the selection.
  function takeOut(surface) {
    const r = window.getSelection().getRangeAt(0);
    const side = (end) => {
      const part = document.createRange();
      part.selectNodeContents(surface);
      if (end) part.setStart(r.endContainer, r.endOffset); else part.setEnd(r.startContainer, r.startOffset);
      return part.toString();
    };
    const [before, after] = [side(false), side(true)];
    if (after.trim() ? !before.trim() && /^\s/.test(after) : !before.trim() || /\s$/.test(before)) document.execCommand('delete');
    else insertTextAtCaret('');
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
    box.setAttribute('data-md2doc-key', copyKey);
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
    if (cellRangeBurst() && e.clipboardData) copyRange(e); else if (!copyFromCell(e)) copyLine(e);
  });

  document.addEventListener('cut', (e) => {
    if (cellRangeBurst() && e.clipboardData) {
      copyRange(e);
      clearCellRangeContents('range-cut');
      paintCellRange();
      return;
    }
    const cell = copyFromCell(e);
    const from = cell || copyLine(e);
    if (!from) return;
    ensureBurst(from);
    const surface = cell ? cell.closest('table') : from;
    snapBurstIfActive(surface, 'cut-pre');
    takeOut(from);
    snapBurstIfActive(surface, 'cut');
  });

  return {
    clipboardGrid, pasteGridIntoTable, insertInlineAtCaret, cleanInline, ownLine,
  };
}

return { create };

});
