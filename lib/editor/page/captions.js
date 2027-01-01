'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageCaptions` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageCaptions = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// Figure and table captions in place: the 「圖 N：」 / 「表 N：」 placeholders, the
// caption being typed, 圖說 below a picture, and the toolbar's
// 「N 項圖表未附說明」 with its list.
//
// Document: blocks, lines.
// Render state: blocksCommits, reconcilePromise.
// Flight state: addLineMap, holds.
// State read: nothing.
// State written: activeEditor.
// Gives: drawCaptionSlots, captionPictureBelow, wireCaptionSlots, capStatusMarkup,
//   wireCaptionStatus.
function create(page) {
  const {
    pageState, renderState, docState, flightState, inlineMd, icons, switchAwayFrom, setDirty, showUnexpectedFailure, RENDER_SUPERSEDED,
    startReconcileRender, commitFencedRangeAndRender, blockContentEl,
    isTransient, trackStructuralKey, nextBlockEl, openRawViaGutter, clearBlockSelection, blockRecOf,
    focusBlockAtLine, escapeAttrText, fitFileName, liveForPress, pressOnBlock, blockElByPress, typeAhead, placeCaretAtSurfaceStart, placeCaretAtEnd,
  } = page;

  // ── v3.40.0: figure and table captions in place ─────────────────────────
  // Owner-approved preview PVSduY6rkHMvQekLpPLLFb (v4). lib/captions.js marks
  // each figure or table with no caption on its edit-mode block
  // (`data-cap="fig|tab"`, `data-cap-n`); this draws 「圖 N：請輸入說明」 below a
  // figure and 「表 N：請輸入說明」 above a table, muted, in the caption's place.
  // A press puts the caret right after 「圖 N：」; Enter writes the caption,
  // prefix included, through ONE commitFencedRangeAndRender over the block's
  // own lines (a 「表 N：…」 paragraph above the table; a 「圖 N：…」 paragraph
  // below a picture or a diagram, which has its own ⠿: v3.44.0, owner choice
  // 2A; a picture's went in its title before), Esc leaves it empty.
  // There is no 略過: a caption (or an image's alt text, or a diagram's own
  // title) is what takes the placeholder away. The placeholder is the block's
  // LAST child (blockContentEl() is its first) and holds no text node at rest:
  // its prefix and words are CSS (`data-prefix`, `data-ph`), so find, copy and
  // the serializers never read it. Never drawn on the reader page, in a PDF or
  // in screenshot mode (CAPTURE_HIDE_EDITOR in lib/md2doc.js).
  const CAP_PLACEHOLDER = '請輸入說明';
  let capEditState = null;
  function capPrefixOf(blockEl) {
    // v3.51.0: the document's own way of numbering, where it is not 「圖 N：」.
    if (blockEl.hasAttribute('data-cap-prefix')) return blockEl.getAttribute('data-cap-prefix');
    return (blockEl.getAttribute('data-cap') === 'tab' ? '表 ' : '圖 ') + blockEl.getAttribute('data-cap-n') + '：';
  }
  function capSlotOf(blockEl) {
    const last = blockEl.lastElementChild;
    return last && last.classList.contains('ed-cap-slot') ? last : null;
  }
  // After every render (rerenderAll()) and at open: one slot on each block that
  // needs one, none anywhere else. A slot being typed into is left alone.
  function drawCaptionSlots() {
    const content = document.querySelector('main.content');
    if (!content) return;
    content.querySelectorAll('.ed-cap-slot').forEach((slot) => {
      const b = slot.parentElement;
      if (capEditState && capEditState.slot === slot) return;
      if (!b || !b.hasAttribute('data-cap') || capSlotOf(b) !== slot || slot.getAttribute('data-prefix') !== capPrefixOf(b)) slot.remove();
    });
    content.querySelectorAll('.ed-block[data-cap]').forEach((b) => {
      if (capSlotOf(b) || b.querySelector('.ed-raw, [data-ed-code-edit], .ed-diagram-panel')) return;
      const slot = document.createElement('div');
      slot.className = 'ed-cap-slot';
      slot.setAttribute('contenteditable', 'false');
      slot.setAttribute('data-kind', b.getAttribute('data-cap'));
      slot.setAttribute('data-prefix', capPrefixOf(b));
      slot.setAttribute('role', 'button');
      slot.setAttribute('aria-label', capPrefixOf(b) + CAP_PLACEHOLDER);
      const text = document.createElement('span');
      text.className = 'ed-cap-text';
      text.setAttribute('data-ph', CAP_PLACEHOLDER);
      slot.appendChild(text);
      b.appendChild(slot);
    });
    updateCaptionStatus();
  }
  // 圖說 on a picture with no title (v3.44.0): its caption is a paragraph below
  // it. One already there takes the caret; else the placeholder is typed in,
  // drawn for the occasion when alt text means there is none (`data-cap-asked`:
  // not counted in the status line, gone when left empty).
  async function captionPictureBelow(blockEl) {
    // Blank rows between are skipped, as lib/captions.js skips blank lines.
    let below = nextBlockEl(blockEl);
    while (below && (below.hasAttribute('data-ed-blank') || isTransient(below))) below = nextBlockEl(below);
    if (below && below.querySelector(':scope > p.md-caption-below')) {
      const rec = blockRecOf(below);
      // The picture the keyboard selected would take the focus back at the next render.
      clearBlockSelection();
      if (blockContentEl(below).classList.contains('ed-wys-armed')) { if (rec) focusBlockAtLine(rec.startLine, true); }
      else await openRawViaGutter(below); // what a click on a caption not edited in place does
      return;
    }
    if (!blockEl.hasAttribute('data-cap')) {
      blockEl.setAttribute('data-cap', 'fig');
      blockEl.setAttribute('data-cap-n', String(figureNumberOf(blockEl)));
      const own = window.md2docNumbering.prefixes(docState.lines).fig[figureNumberOf(blockEl) - 1];
      if (own) blockEl.setAttribute('data-cap-prefix', own.prefix);
      blockEl.setAttribute('data-cap-asked', '');
      drawCaptionSlots();
    }
    await startCaptionEdit(blockEl);
    if (!(capEditState && capEditState.blockEl === blockEl)) dropAskedCaption(blockEl);
  }
  // The picture's number: lib/captions.js's count, every top-level picture and
  // diagram fence in document order. Counted here, when it is asked for: in the
  // block's HTML it would make every later picture differ whenever one is added.
  function figureNumberOf(blockEl) {
    let n = 0;
    for (const el of document.querySelectorAll('main.content .ed-block')) {
      if (el.hasAttribute('data-image')) n++;
      else if (el.getAttribute('data-block-type') === 'code') {
        const rec = blockRecOf(el);
        if (rec && /^ {0,3}(?:`{3,}|~{3,})\s*(?:mermaid|dot|graphviz|wavedrom)(?=\s|$)/i.test(docState.lines[rec.startLine - 1] || '')) n++;
      }
      if (el === blockEl) break;
    }
    return n;
  }
  function dropAskedCaption(blockEl) {
    if (!blockEl.hasAttribute('data-cap-asked')) return;
    for (const a of ['data-cap', 'data-cap-n', 'data-cap-prefix', 'data-cap-asked']) blockEl.removeAttribute(a);
    const slot = capSlotOf(blockEl);
    if (slot) slot.remove();
  }
  function capTextOf(s) { return (s.text.textContent || '').replace(/\s+/g, ' ').trim(); }
  function capLineOf(s, words) {
    // Plain text was typed: written as typing it in the paragraph would be.
    const typed = document.createElement('p');
    typed.textContent = words;
    return s.prefix + inlineMd.serializeInline(typed).md;
  }
  // The block's lines with the caption written in, as the file will hold them.
  function capValueOf(s, words) {
    const caption = capLineOf(s, words);
    if (s.kind === 'tab') return caption + '\n\n' + s.source;
    return s.source + '\n\n' + caption;
  }
  // The press may wait for what was typed before it, whose write draws the block anew.
  function openCaption(blockEl) {
    const press = pressOnBlock(blockEl);
    typeAhead((still) => startCaptionEdit(blockEl.isConnected ? blockEl : blockElByPress(press) || blockEl, still)).catch(showUnexpectedFailure);
  }
  function focusCaptionOf(blockEl) {
    const all = Array.prototype.slice.call(document.querySelectorAll('main.content .ed-block'));
    const at = all.indexOf(blockEl);
    const by = [[all[at - 1], '.md-caption-above'], [all[at + 1], '.md-caption-below']].find(([b, css]) => b && b.querySelector(css));
    const rec = by && blockRecOf(by[0]);
    if (rec) focusBlockAtLine(rec.startLine, true);
  }
  async function startCaptionEdit(blockEl, still) {
    if (capEditState && capEditState.blockEl === blockEl && !capEditState.inflight) { capEditState.text.focus(); return; }
    // What was typed elsewhere is written first, and that redraws this block.
    blockEl = await liveForPress(blockEl, { still });
    if (!blockEl || pageState.activeEditor) return;
    const slot = capSlotOf(blockEl);
    const rec = blockRecOf(blockEl);
    if (!slot) focusCaptionOf(blockEl); // written since the press
    if (!slot || !rec) return;
    const s = {
      blockEl, slot, text: slot.querySelector('.ed-cap-text'), kind: blockEl.getAttribute('data-cap'),
      blockType: blockEl.getAttribute('data-block-type'), prefix: capPrefixOf(blockEl),
      blockId: rec.id, startLine: rec.startLine, endLine: rec.endLine,
      source: docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n'), inflight: null, editor: null,
    };
    s.editor = {
      blockEl,
      hasChanges: () => capTextOf(s) !== '',
      snapshot: () => {
        const value = capValueOf(s, capTextOf(s));
        return { blockId: s.blockId, range: null, startLine: s.startLine, endLine: s.endLine, source: s.source, value, caret: value.length };
      },
      beside: { el: slot, above: s.kind === 'tab', text: () => capLineOf(s, capTextOf(s)) },
      commitNow: () => commitCaptionEdit(s),
      cancelNow: () => commitCaptionEdit(s),
      reanchor: () => reanchorCaptionEdit(s),
      end: () => endCaptionEdit(s, true),
    };
    pageState.activeEditor = s.editor;
    capEditState = s;
    slot.setAttribute('data-editing', '');
    s.text.setAttribute('contenteditable', 'plaintext-only');
    s.text.focus();
    const sel = window.getSelection();
    if (sel) { const r = document.createRange(); r.selectNodeContents(s.text); r.collapse(false); sel.removeAllRanges(); sel.addRange(r); }
  }
  function reanchorCaptionEdit(s) {
    const raw = s.blockEl.getAttribute('data-block-id');
    const b = raw === null ? null : docState.blocks.find((x) => x.id === Number(raw));
    if (b && b.endLine >= b.startLine && docState.lines.slice(b.startLine - 1, b.endLine).join('\n') === s.source) {
      s.blockId = b.id; s.startLine = b.startLine; s.endLine = b.endLine;
      return true;
    }
    endCaptionEdit(s, true);
    return false;
  }
  function endCaptionEdit(s, clear) {
    if (pageState.activeEditor === s.editor) pageState.activeEditor = null;
    if (capEditState === s) capEditState = null;
    if (s.slot.isConnected) {
      s.slot.removeAttribute('data-editing');
      s.text.removeAttribute('contenteditable');
      if (clear) s.text.textContent = '';
      if (document.activeElement === s.text) s.text.blur();
    }
    dropAskedCaption(s.blockEl);
    setDirty();
  }
  async function commitCaptionEdit(s) {
    if (!s.inflight) s.inflight = commitCaptionEditBody(s).finally(() => { s.inflight = null; });
    return (await s.inflight) !== false;
  }
  async function commitCaptionEditBody(s) {
    const words = capTextOf(s);
    if (words === '') { endCaptionEdit(s, true); return true; }
    if (renderState.blocksCommits) {
      if (!renderState.reconcilePromise) startReconcileRender();
      return false;
    }
    if (docState.lines.slice(s.startLine - 1, s.endLine).join('\n') !== s.source) { endCaptionEdit(s, true); return true; }
    // Enter or a save, not a press elsewhere: the caret stays in the caption,
    // which is an ordinary paragraph from here on.
    const stays = document.activeElement === s.text;
    const line = s.kind === 'tab' ? s.startLine + 2 : s.startLine; // a table's caption stands above it
    flightState.addLineMap({ ids: { [s.blockId]: line }, provisional: null }, docState.lines.length);
    const r = await commitFencedRangeAndRender(s.startLine, s.endLine, capValueOf(s, words));
    if (r === null) { endCaptionEdit(s, true); return true; }
    if (r === false || r === RENDER_SUPERSEDED) return r;
    endCaptionEdit(s, true);
    drawCaptionSlots();
    if (stays) focusBlockAtLine(s.kind === 'tab' ? s.startLine : s.endLine + 2, true);
    return true;
  }
  function wireCaptionSlots() {
    // Window capture, ahead of every document listener: a press or a key in a
    // slot is the slot's alone (the click delegator, block selection and the
    // surface keys never see it).
    const own = (e) => !!(e.target && e.target.closest && e.target.closest('.ed-cap-slot'));
    // The press's own mouseup and click are the slot's too, wherever they land:
    // WebKit (measured) targets them away from the slot it just focused (a
    // Graphviz block's svg, so the click went to the block and the click
    // delegator opened its raw box; for a table, main.content, read as a press
    // outside every block, which ended the caption being typed).
    let pressActive = false;
    const ownPress = (e) => own(e) || pressActive;
    window.addEventListener('mousedown', (e) => {
      pressActive = false;
      if (!own(e) || e.button !== 0) return;
      e.stopPropagation();
      const slot = e.target.closest('.ed-cap-slot');
      pressActive = true;
      if (slot.hasAttribute('data-editing') && !flightState.holds) { // the caret goes where it was pressed, off the words to the nearer end
        const text = slot.querySelector('.ed-cap-text');
        if (text.contains(e.target)) return;
        e.preventDefault();
        text.focus();
        if (e.clientX < text.getBoundingClientRect().left) placeCaretAtSurfaceStart(text); else placeCaretAtEnd(text);
        return;
      }
      e.preventDefault();
      openCaption(slot.parentElement);
    }, true);
    for (const type of ['mouseup', 'click', 'dblclick', 'pointerup']) {
      window.addEventListener(type, (e) => {
        if (!ownPress(e)) return;
        e.stopPropagation();
        if (type === 'click' || type === 'dblclick') pressActive = false;
      }, true);
    }
    window.addEventListener('pointerdown', (e) => { if (own(e)) e.stopPropagation(); }, true);
    window.addEventListener('keydown', (e) => {
      const s = capEditState;
      if (!s || e.target !== s.text) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) return; // the save is the page's
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        trackStructuralKey(typeAhead(() => commitCaptionEdit(s), true)).catch(showUnexpectedFailure); // what is typed next goes on in what it draws
      } else if (e.key === 'Escape') {
        e.preventDefault();
        endCaptionEdit(s, true);
      }
    }, true);
    for (const type of ['keyup', 'keypress', 'beforeinput', 'input', 'paste', 'compositionstart', 'compositionend']) {
      window.addEventListener(type, (e) => { if (capEditState && e.target === capEditState.text) e.stopPropagation(); }, true);
    }
    document.addEventListener('focusout', (e) => {
      const s = capEditState;
      if (!s || e.target !== s.text) return;
      if (flightState.holds && capTextOf(s) === '') return; // its words are still held
      // Left with words: they are written (as Enter would); left empty: nothing.
      switchAwayFrom();
    });
  }

  // The toolbar's 「N 項圖表未附說明」, first in the status slot (so the
  // row's own fitting, layoutToolbar() and fitFileName(), make room for it),
  // gone at N = 0. A press lists them (.ed-cap-list); 前往 scrolls to one and
  // puts the caret in its placeholder.
  function captionNeeds() {
    return Array.prototype.slice.call(document.querySelectorAll('main.content .ed-block[data-cap]:not([data-cap-asked])'));
  }
  function capStatusMarkup() {
    const n = captionNeeds().length;
    if (!n) return '';
    return '<button type="button" class="ed-cap-status" tabindex="-1" aria-haspopup="true" title="' + n + ' 項圖表未附說明">' +
      '<svg class="ed-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.2 2" aria-hidden="true"><circle cx="8" cy="8" r="6"/></svg>' +
      '<span class="ed-cap-status-text">' + n + ' 項圖表未附說明</span><span class="ed-cap-status-n" aria-hidden="true">' + n + '</span></button>' +
      '<span class="ed-cap-status-sep" aria-hidden="true"></span>';
  }
  function updateCaptionStatus() {
    const statusEl = document.querySelector('.ed-toolbar-status');
    if (!statusEl) return;
    statusEl.querySelectorAll(':scope > .ed-cap-status, :scope > .ed-cap-status-sep').forEach((x) => x.remove());
    const html = capStatusMarkup();
    if (html) statusEl.insertAdjacentHTML('afterbegin', html);
    else closeCaptionList();
    fitFileName();
    if (capListEl) fillCaptionList();
  }
  let capListEl = null;
  function closeCaptionList() {
    if (capListEl) { capListEl.remove(); capListEl = null; }
    const b = document.querySelector('.ed-cap-status');
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  function capItemLabel(b) {
    const type = b.getAttribute('data-block-type');
    if (b.getAttribute('data-cap') === 'tab') {
      const heads = Array.prototype.map.call(b.querySelectorAll('table thead th'), (th) => (th.textContent || '').trim()).filter(Boolean);
      return heads.length ? heads.join('／') : '表格';
    }
    if (type === 'paragraph') {
      // The file name as the Markdown writes it (the page's src is inlined).
      const rec = blockRecOf(b);
      const src = rec ? docState.lines.slice(rec.startLine - 1, rec.endLine).join('\n') : '';
      const m = /!\[[^\]]*\]\(\s*<?([^)\s>]+)/.exec(src);
      let name = m ? m[1].split(/[\\/]/).pop() : '';
      try { name = decodeURIComponent(name); } catch (e) { /* a stray % stays as written */ }
      return name ? '圖片 ' + name : '圖片';
    }
    if (b.querySelector('.mermaid')) {
      // The diagram's kind, from its first keyword (the preview's 「Mermaid 狀態圖」).
      const rec = blockRecOf(b);
      const body = rec ? docState.lines.slice(rec.startLine, rec.endLine - 1).join('\n') : '';
      const kw = (/^\s*(?:%%[^\n]*\n\s*)*([A-Za-z][\w-]*)/.exec(body.replace(/^\s*---[\s\S]*?\n---\s*\n/, '')) || [])[1] || '';
      const kind = { stateDiagram: '狀態圖', 'stateDiagram-v2': '狀態圖', sequenceDiagram: '循序圖', flowchart: '流程圖', graph: '流程圖',
        classDiagram: '類別圖', erDiagram: 'ER 圖', gantt: '甘特圖', pie: '圓餅圖', timeline: '時間軸', mindmap: '心智圖' }[kw];
      return 'Mermaid ' + (kind || '圖');
    }
    if (b.querySelector('.graphviz')) return 'Graphviz 圖';
    return 'WaveDrom 圖';
  }
  function capSectionOf(b) {
    for (let p = b.previousElementSibling; p; p = p.previousElementSibling) {
      if (p.getAttribute && p.getAttribute('data-block-type') === 'heading') {
        const h = p.querySelector('h1, h2, h3, h4, h5, h6');
        if (h && h.tagName !== 'H1') return (h.textContent || '').replace(/#\s*$/, '').trim();
        if (h) return '';
      }
    }
    return '';
  }
  function fillCaptionList() {
    const needs = captionNeeds();
    const ico = (b) => b.getAttribute('data-cap') === 'tab' ? 'table' : b.getAttribute('data-block-type') === 'paragraph' ? 'image' : 'workflow';
    capListEl.innerHTML = '<div class="ed-cap-list-title">未附說明的圖表（' + needs.length + '）</div>';
    needs.forEach((b) => {
      const row = document.createElement('div');
      row.className = 'ed-cap-row';
      const section = capSectionOf(b);
      row.innerHTML = '<span class="ed-cap-row-ico">' + icons.svg(ico(b), 14) + '</span>' +
        '<span class="ed-cap-row-k"><span>' + escapeAttrText(capPrefixOf(b).replace(/：$/, '')) + '　' + escapeAttrText(capItemLabel(b)) + '</span>' +
        (section ? '<small>' + escapeAttrText(section) + '</small>' : '') + '</span>';
      const go = document.createElement('button');
      go.type = 'button';
      go.className = 'ed-cap-go';
      go.textContent = '前往';
      go.addEventListener('click', (e) => {
        // Ahead of the click delegator, which would read a press on the list
        // (already detached by then) as a press outside every block and end
        // the edit this opens.
        e.stopPropagation();
        closeCaptionList();
        b.scrollIntoView({ block: 'center' });
        openCaption(b);
      });
      row.appendChild(go);
      capListEl.appendChild(row);
    });
  }
  function toggleCaptionList(btn) {
    if (capListEl) { closeCaptionList(); return; }
    capListEl = document.createElement('div');
    capListEl.className = 'ed-cap-list';
    capListEl.setAttribute('role', 'dialog');
    capListEl.setAttribute('aria-label', '未附說明的圖表');
    fillCaptionList();
    document.body.appendChild(capListEl);
    const r = btn.getBoundingClientRect();
    const w = capListEl.getBoundingClientRect().width;
    capListEl.style.top = (r.bottom + 2) + 'px';
    capListEl.style.left = Math.max(4, Math.min(r.right - w, window.innerWidth - w - 4)) + 'px';
    btn.setAttribute('aria-expanded', 'true');
  }
  function wireCaptionStatus() {
    document.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.ed-cap-status, .ed-cap-list')) e.preventDefault();
    }, true);
    document.addEventListener('click', (e) => {
      const t = e.target && e.target.closest ? e.target : null;
      if (!t) return;
      const btn = t.closest('.ed-cap-status');
      if (btn) { toggleCaptionList(btn); return; }
      if (capListEl && !t.closest('.ed-cap-list')) closeCaptionList();
    }, true);
    document.addEventListener('keydown', (e) => {
      if (capListEl && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCaptionList(); }
    }, true);
    window.addEventListener('resize', () => { if (capListEl) closeCaptionList(); });
  }

  return {
    drawCaptionSlots, captionPictureBelow, wireCaptionSlots, capStatusMarkup, wireCaptionStatus,
  };
}

return { create };

});
