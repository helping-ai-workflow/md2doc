'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageQuoteBody` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageQuoteBody = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A quote or a callout edited in place: which ones can be, how its lines are read
// and written with the `>` column, the fenced code inside it (an island with its
// own code edit), and a press on a task item's box. The keys are quote-keys.js.
//
// Document: blocks, lines.
// Render state: reconcileEpoch.
// State read: nothing.
// State written: nothing.
// Gives: quoteBodyOf, isQuoteBody, unquoted, quoteWritten, canWysiwygForQuote, prepareQuoteBody, toggleQuoteTask,
// quoteRawReason, isQuoteCodeIsland, codeBlockRange, quoteCodeIslandAt, quotePrefixed, quoteEdgePara, focusQuoteBody,
// quoteMarkerOf, quoteTaskBox.

// Lines with one `>` column taken off.
const unquoted = (list) => list.map((l) => l.replace(/^ {0,3}> ?/, ''));

// The fenced code blocks at the quote's own top level: [{ start, end }],
// indices into quoteContentLines().lines (an unclosed fence runs to the end).
function quoteFenceRanges(src) {
  const out = [];
  for (let i = 0; i < src.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(src[i]);
    if (!m) continue;
    if (m[1][0] === '`' && src[i].slice(m[0].length).indexOf('`') !== -1) continue;
    const close = new RegExp('^ {0,3}' + (m[1][0] === '`' ? '`' : '~') + '{' + m[1].length + ',}[ \\t]*$');
    let j = i + 1;
    while (j < src.length && !close.test(src[j])) j++;
    out.push({ start: i, end: Math.min(j, src.length - 1) });
    i = j;
  }
  return out;
}

// v3.35.0: the fenced code blocks of the quote's own body AND of every quote
// nested in it, in document order (the order quoteIslandPres() finds their
// <pre>s): [{ start, end, depth }], `depth` the nested quotes around it. A
// run of `>` lines is a nested quote, read again with that column off.
function quoteFenceRangesDeep(src, base, depth, out) {
  base = base || 0;
  depth = depth || 0;
  out = out || [];
  for (let i = 0; i < src.length;) {
    if (/^ {0,3}>/.test(src[i])) {
      let j = i;
      while (j < src.length && /^ {0,3}>/.test(src[j])) j++;
      quoteFenceRangesDeep(src.slice(i, j).map((l) => l.replace(/^ {0,3}> ?/, '')), base + i, depth + 1, out);
      i = j;
      continue;
    }
    const f = quoteFenceRanges(src.slice(i))[0];
    if (f && f.start === 0) {
      out.push({ start: base + i, end: base + i + f.end, depth });
      i += f.end + 1;
      continue;
    }
    i++;
  }
  return out;
}

// A line of a nested quote with its `depth` columns off.
function quoteStripDepth(l, depth) {
  let s = String(l);
  for (let d = 0; d < depth; d++) s = s.replace(/^ {0,3}> ?/, '');
  return s;
}

// A fence written back inside its quote: `> ` before every line, a bare `>`
// for an empty one (quoteBlockText()'s spelling).
function quotePrefixed(text, prefix) {
  if (!prefix) return text;
  return String(text).split('\n').map((l) => (l === '' ? prefix.replace(/ +$/, '') : prefix + l)).join('\n');
}

function create(page) {
  const {
    renderState, docState, inlineMd, listMd, switchAwayFrom, showError, showUnexpectedFailure, isFencedCodeBlock,
    editCodeInPlace, commitFencedRangeAndRender, DROPPED_GESTURE_MESSAGE, unseenIn, ownsOpenSession, keepUnwritten,
    blockElAtLine, blockRecOf, captureBlockIdentity, settleCommits, refindBlock, captureCaretBeforeCheckbox,
    restoreCaretAfterCheckbox, typeAhead,
  } = page;

  // v3.28.0: a blockquote block's editable body (lib/md2doc.js wraps a
  // top-level quote's content in .ed-quote-body on the edit page), or null.
  function quoteBodyOf(blockEl) {
    return blockEl.querySelector(':scope > blockquote > .ed-quote-body');
  }
  function isQuoteBody(el) {
    return !!el && el.nodeType === 1 && el.classList.contains('ed-quote-body');
  }
  // Armed only when every child is a paragraph that round-trips and the
  // block's lines all carry the `>` column (a lazy continuation line would be
  // rewritten by the first edit) — anything else keeps MD 原始碼.
  // v3.32.0: or a list / fenced code (prepareQuoteBody()), and then only when
  // the whole body, untouched, writes back exactly the lines it came from.
  const quoteWritten = (md, marker, body, rec) => [inlineMd.quoteBlockText(md, marker, body)].concat(unseenIn(rec)).join('\n');
  function canWysiwygForQuote(blockEl) {
    const body = quoteBodyOf(blockEl);
    if (!body) return false;
    const ser = inlineMd.serializeQuoteBody(body);
    if (ser.unsupported.length) return false;
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine || rec.hidden) return false;
    for (let n = rec.startLine; n <= rec.endLine; n++) {
      if (!/^ {0,3}>/.test(String(docState.lines[n - 1] || ''))) return false;
    }
    if (body.hasAttribute('data-ed-list-style') &&
        quoteWritten(ser.md, quoteMarkerOf(blockEl, rec), body, rec) !== docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n')) {
      return false;
    }
    return true;
  }
  // ── v3.32.0: lists and fenced code inside a quote / callout ────────────
  // The quote's lines with the `>` column taken off (and a callout's marker
  // line left out): `offset` is how many file lines come before lines[0].
  function quoteContentLines(blockEl, rec) {
    if (!rec || rec.endLine < rec.startLine) return null;
    const marker = quoteMarkerOf(blockEl, rec) ? 1 : 0;
    const out = [];
    for (let n = rec.startLine + marker; n <= rec.endLine; n++) {
      const l = String(docState.lines[n - 1] || '');
      const m = /^ {0,3}> ?/.exec(l);
      if (!m) return null;
      out.push(l.slice(m[0].length));
    }
    return { lines: out, offset: marker };
  }
  // The <pre>s a quote body edits as islands: its own and its nested quotes',
  // in document order (never one inside a list item: that is unsupported).
  function quoteIslandPres(container, out) {
    out = out || [];
    Array.prototype.forEach.call(container.children, (k) => {
      if (k.nodeName === 'PRE') out.push(k);
      else if (k.classList && k.classList.contains('ed-qcode')) out.push(k.firstElementChild);
      else if (k.nodeName === 'BLOCKQUOTE') quoteIslandPres(k, out);
    });
    return out;
  }
  // At arm time, on a body that holds a list or a <pre>: the file's list style
  // for the serializer, and each <pre> wrapped in a .ed-qcode island that the
  // body's caret never enters (contenteditable=false) and that carries its
  // fence's lines. A <pre> that is not one of those fences (indented code, a
  // diagram) stays bare and reads as unsupported: MD 原始碼.
  function prepareQuoteBody(blockEl) {
    const body = quoteBodyOf(blockEl);
    if (!body) return;
    // v3.35.0: or a nested quote (whose lists and code count too).
    if (!body.querySelector('ul, ol, pre, blockquote')) return;
    const rec = blockRecOf(blockEl);
    const src = quoteContentLines(blockEl, rec);
    if (!src) return;
    body.setAttribute('data-ed-list-style', JSON.stringify(inlineMd.quoteListStyleOf(src.lines,
      docState.lines.slice(rec.startLine - 1, rec.endLine))));
    // v3.34.0: a task item's box is the editor's own checkbox, as outside a
    // quote (the reader's disabled <input> is not one a press can toggle).
    Array.prototype.forEach.call(body.querySelectorAll('li.task-item'), (li) => {
      const input = li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]');
      if (!input) return;
      const box = quoteTaskBox(input.checked || input.hasAttribute('checked'), input.getAttribute('aria-label') || '');
      input.replaceWith(box);
      // The gap after the box is CSS (a typed-into item loses the space node).
      if (box.nextSibling && box.nextSibling.nodeType === 3 && /^[ \t]+$/.test(box.nextSibling.data)) box.nextSibling.remove();
    });
    const fences = quoteFenceRangesDeep(src.lines);
    const pres = quoteIslandPres(body);
    if (pres.length !== fences.length) return;
    pres.forEach((pre, k) => {
      const wrap = document.createElement('div');
      wrap.className = 'ed-qcode';
      wrap.setAttribute('contenteditable', 'false');
      wrap.setAttribute('data-ed-qcode', String(k));
      wrap.setAttribute('data-ed-fence', src.lines.slice(fences[k].start, fences[k].end + 1)
        .map((l) => quoteStripDepth(l, fences[k].depth)).join('\n'));
      pre.parentNode.insertBefore(wrap, pre);
      wrap.appendChild(pre);
    });
  }
  // v3.34.0: a press on a task item's box inside a quote, as on one outside
  // (the press is held, so the caret stays): what was being typed is written
  // first, then the box flips and the quote is written as ONE op (one undo
  // step), and the caret goes back where it was. The quote is found again by
  // its identity, the box by its index among the quote's boxes.
  async function toggleQuoteTask(checkEl) {
    const qb = checkEl.closest('.ed-block');
    const body0 = qb && quoteBodyOf(qb);
    if (!body0 || !body0.classList.contains('ed-wys-armed')) return;
    const index = Array.prototype.indexOf.call(body0.querySelectorAll('.ed-li-check'), checkEl);
    const was = checkEl.getAttribute('data-checked');
    const identity = captureBlockIdentity(qb);
    const self = ownsOpenSession(qb);
    const keepCaret = captureCaretBeforeCheckbox([]);
    const pressEpoch = renderState.reconcileEpoch;
    if (!(await switchAwayFrom())) return;
    await settleCommits();
    if (renderState.reconcileEpoch !== pressEpoch) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    const live = refindBlock(qb, identity, self);
    const body = live && quoteBodyOf(live);
    const box = body && body.classList.contains('ed-wys-armed') ? body.querySelectorAll('.ed-li-check')[index] : null;
    const rec = live && blockRecOf(live);
    if (!box || !rec || box.getAttribute('data-checked') !== was) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    const now = was !== '1';
    box.setAttribute('data-checked', now ? '1' : '0');
    box.setAttribute('aria-checked', String(now));
    const ser = inlineMd.serializeQuoteBody(body);
    if (ser.unsupported.length) { box.setAttribute('data-checked', was); box.setAttribute('aria-checked', String(!now)); keepUnwritten(); return; }
    const text = quoteWritten(ser.md, quoteMarkerOf(live, rec), body, rec);
    const r = await commitFencedRangeAndRender(rec.startLine, rec.endLine, text);
    if (r === true) restoreCaretAfterCheckbox(keepCaret);
  }
  // Why a quote opened MD 原始碼 instead of its text: '' when it is armed.
  function quoteRawReason(blockEl) {
    const body = quoteBodyOf(blockEl);
    if (!body || body.classList.contains('ed-wys-armed') || body.hasAttribute('data-ed-qcode-open')) return '';
    const what = body.querySelector('table') ? '表格'
      : body.querySelector('svg, .mermaid, [data-md2doc-diagram], .ed-diagram') ? '圖表'
        : '不支援的格式';
    return '引用框裡有' + what + '，請在原始碼修改';
  }
  // The press, not the click, opens an island's code edit: the press moves
  // focus out of whatever was being typed, whose commit can redraw the page
  // before the click arrives (the click then lands on no island at all;
  // measured: type in one quote, press the code in another, nothing opened).
  // Held from the body (preventDefault), so the caret never lands beside it.
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const q = e.target && e.target.closest ? e.target.closest('.ed-qcode') : null;
    if (!q || q.querySelector('[data-ed-code-edit]') || !isFencedCodeBlock(q)) return;
    e.preventDefault();
    typeAhead(() => editCodeInPlace(q, { clientX: e.clientX, clientY: e.clientY })).catch(showUnexpectedFailure);
  }, true);
  function isQuoteCodeIsland(el) {
    return !!el && el.nodeType === 1 && el.classList.contains('ed-qcode');
  }
  // A fenced code block's lines: its own block, or (an island) the fence's
  // lines inside its quote with the `>` column off. { blockId, startLine,
  // endLine, src (lines as the fence parser reads them), prefix }, or null.
  function codeBlockRange(el) {
    if (isQuoteCodeIsland(el)) {
      const qb = el.closest('.ed-block');
      const body = qb && quoteBodyOf(qb);
      if (!body || !(body.classList.contains('ed-wys-armed') || body.hasAttribute('data-ed-qcode-open')) ||
          !body.contains(el)) return null;
      const rec = blockRecOf(qb);
      const src = quoteContentLines(qb, rec);
      if (!src) return null;
      const f = quoteFenceRangesDeep(src.lines)[Number(el.getAttribute('data-ed-qcode'))];
      if (!f) return null;
      const startLine = rec.startLine + src.offset + f.start;
      // v3.35.0: an island in a nested quote carries every column around it,
      // spelled as the file does (`> > `, or `>> `).
      const tight = f.depth && JSON.parse(body.getAttribute('data-ed-list-style') || '{}').qtight;
      let prefix = '> ';
      for (let d = 0; d < f.depth; d++) prefix = (tight ? prefix.replace(/ $/, '') : prefix) + '> ';
      return { blockId: rec.id, startLine, endLine: startLine + (f.end - f.start),
        src: src.lines.slice(f.start, f.end + 1).map((l) => quoteStripDepth(l, f.depth)), prefix,
        quoteStart: rec.startLine, index: Number(el.getAttribute('data-ed-qcode')) };
    }
    const rec = blockRecOf(el);
    if (!rec || rec.endLine < rec.startLine) return null;
    // A list item's code: the item's column off, unless a line stands left of it.
    const held = rec.held ? listMd.heldBody(docState.lines, docState.blocks, rec) : { src: docState.lines.slice(rec.startLine - 1, rec.endLine), prefix: '' };
    return held && Object.assign({ blockId: rec.id, startLine: rec.startLine, endLine: rec.endLine }, held);
  }
  // The island at `index` in the quote that now starts at `quoteStart`.
  function quoteCodeIslandAt(quoteStart, index) {
    const qb = blockElAtLine(quoteStart);
    return qb ? qb.querySelector('.ed-quote-body.ed-wys-armed .ed-qcode[data-ed-qcode="' + index + '"]') : null;
  }
  // The caret at the start of the body's first paragraph, or at the end of
  // its last (never on the body itself, where typed text would land outside
  // a paragraph).
  // v3.35.0: a body that starts (ends) with a nested quote: that quote's
  // first (last) paragraph, as deep as the quotes go.
  function quoteEdgePara(body, atEnd) {
    let n = atEnd ? body.lastElementChild : body.firstElementChild;
    while (n && n.nodeName === 'BLOCKQUOTE') n = atEnd ? n.lastElementChild : n.firstElementChild;
    if (n && n.nodeName === 'P') return n;
    const paras = body.querySelectorAll(':scope > p');
    return paras.length ? paras[atEnd ? paras.length - 1 : 0] : null;
  }
  function focusQuoteBody(body, atEnd) {
    if (!body) return;
    const p = quoteEdgePara(body, atEnd) || body;
    body.focus();
    const r = document.createRange();
    r.selectNodeContents(p);
    if (atEnd && p.lastChild && p.lastChild.nodeName === 'BR' && p.lastChild.getAttribute('data-ed-tail') === '1') {
      r.setEndBefore(p.lastChild);
    }
    r.collapse(!atEnd);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
  }
  // The callout's marker line as the file has it ('' for a plain quote).
  function quoteMarkerOf(blockEl, rec) {
    if (!rec || !blockEl.querySelector(':scope > blockquote.callout')) return '';
    return String(docState.lines[rec.startLine - 1] || '');
  }

  function quoteTaskBox(checked, label) {
    const box = document.createElement('span');
    box.className = 'ed-li-check';
    box.setAttribute('contenteditable', 'false');
    box.setAttribute('data-checked', checked ? '1' : '0');
    box.setAttribute('role', 'checkbox');
    box.setAttribute('aria-checked', String(!!checked));
    box.setAttribute('aria-label', label);
    return box;
  }

  return {
    quoteBodyOf, isQuoteBody, unquoted, quoteWritten, canWysiwygForQuote, prepareQuoteBody, toggleQuoteTask,
    quoteRawReason, isQuoteCodeIsland, codeBlockRange, quoteCodeIslandAt, quotePrefixed, quoteEdgePara,
    focusQuoteBody, quoteMarkerOf, quoteTaskBox,
  };
}

return { create, unquoted, quoteFenceRanges, quoteFenceRangesDeep, quoteStripDepth, quotePrefixed };
});
