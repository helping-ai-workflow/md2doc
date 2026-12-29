'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageHeadingTools` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageHeadingTools = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// 重新編號標題 (a heading's ⠿ menu) and 複製此節 (the button beside a heading). The pure cores are
// lib/editor/renumber.js and lib/section-copy.js.
//
// State read: lines, blocks, activeBanner.
// State written: nothing.
// Gives: renumberHeadingsViaMenu, buildSecTools.
function create(page) {
  const {
    pageState, switchAwayFrom, showBanner, dismissBannerEl, showNotice, showUnexpectedFailure,
    commitFencedRangeAndRender, blockContentEl, settleCommits, undoViaToolbar,
  } = page;

  // ── v3.28.0 (16): 重新編號標題 ─────────────────────────────────────────
  // From a heading's ⠿. Every numbered heading of the document gets the number
  // its place gives it (lib/editor/renumber.js decides which and to what); a
  // notice that stays until answered says how many change, and 重新編號 writes
  // them all as ONE op, so one Ctrl+Z (or the 復原 of the done notice) takes
  // every one of them back. Only the heading lines change, byte for byte
  // everything else is the file's.
  function headingLineParts(rec) {
    const line = String(pageState.lines[rec.startLine - 1] || '');
    const atx = /^( {0,3}#{1,6}[ \t]+)(.*?)([ \t]+#+[ \t]*)?$/.exec(line);
    if (atx && rec.endLine === rec.startLine) {
      return { depth: atx[1].trim().length, prefix: atx[1], text: atx[2], suffix: atx[3] || '' };
    }
    // A setext heading: its text line, then the `===` / `---` underline.
    const under = String(pageState.lines[rec.endLine - 1] || '').trim();
    if (rec.endLine > rec.startLine && /^(=+|-+)$/.test(under)) {
      const lead = /^[ \t]*/.exec(line)[0];
      return { depth: under[0] === '=' ? 1 : 2, prefix: lead, text: line.slice(lead.length), suffix: '' };
    }
    return null;
  }
  function planDocumentRenumber() {
    const heads = pageState.blocks.filter((b) => b.type === 'heading')
      .map((b) => ({ rec: b, parts: headingLineParts(b) })).filter((h) => h.parts);
    const changes = window.md2docRenumber.planRenumber(heads.map((h) => ({ depth: h.parts.depth, text: h.parts.text })));
    return changes.map((c) => Object.assign({}, c, { head: heads[c.index] }));
  }
  async function renumberHeadingsViaMenu() {
    // The caret stays where it was while the notice asks: an edit still open
    // in a heading is committed by 重新編號 (applyRenumber), which plans again.
    await settleCommits();
    const changes = planDocumentRenumber();
    if (!changes.length) { showNotice(window.md2docRenumber.NOTHING_MESSAGE); return; }
    showBanner(window.md2docRenumber.confirmMessage(changes), [
      { label: '重新編號', onClick: () => { dismissActiveBanner(); applyRenumber().catch(showUnexpectedFailure); } },
      { label: '取消', alt: true, onClick: () => dismissActiveBanner() },
    ], null, 'notice', { persist: true, className: 'ed-choice' });
  }
  function dismissActiveBanner() { if (pageState.activeBanner) dismissBannerEl(pageState.activeBanner); }
  async function applyRenumber() {
    await settleCommits();
    if (!(await switchAwayFrom())) return;
    // Planned again on the document as it is now: the notice may have stood
    // while the file changed.
    const changes = planDocumentRenumber();
    if (!changes.length) { showNotice(window.md2docRenumber.NOTHING_MESSAGE); return; }
    const start = changes[0].head.rec.startLine;
    const end = changes[changes.length - 1].head.rec.startLine;
    const out = pageState.lines.slice(start - 1, end);
    changes.forEach((c) => {
      const p = c.head.parts;
      out[c.head.rec.startLine - start] = p.prefix + c.text + p.suffix;
    });
    const ok = await commitFencedRangeAndRender(start, end, out.join('\n'));
    if (ok === false || ok === null) return;
    showBanner(window.md2docRenumber.doneMessage(changes.length), '復原', () => {
      dismissActiveBanner();
      undoViaToolbar().catch(showUnexpectedFailure);
    }, 'notice', { className: 'ed-choice' });
  }

  // ── v3.28.0 (18): 複製此節 on the edit page ───────────────────────────
  // The reader's button, drawn beside each heading's editable surface (never
  // inside it: the heading's own element is what gets serialized) and placed
  // where the reader draws it, right after the text and a #. lib/section-copy.js
  // builds the clipboard; the Markdown is the section's lines as the editor
  // holds them.
  function buildSecTools() {
    const tools = document.createElement('span');
    tools.className = 'ed-sec-tools';
    tools.setAttribute('contenteditable', 'false');
    tools.setAttribute('data-md2doc-chrome', '');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sec-copy';
    b.setAttribute('data-edit-sec-copy', '');
    b.title = '複製此節';
    b.setAttribute('aria-label', '複製此節');
    b.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
      '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>';
    tools.appendChild(b);
    return tools;
  }
  // Puts the tools right after the heading's last line of text, at its font.
  function placeSecTools(blockEl) {
    const tools = blockEl.querySelector(':scope > .ed-sec-tools');
    const h = blockContentEl(blockEl);
    if (!tools || !h) return;
    const cs = getComputedStyle(h);
    tools.style.fontSize = cs.fontSize;
    tools.style.lineHeight = cs.lineHeight;
    const r = document.createRange();
    r.selectNodeContents(h);
    const rects = Array.prototype.filter.call(r.getClientRects(), (x) => x.width > 0 || x.height > 0);
    const last = rects.length ? rects[rects.length - 1] : h.getBoundingClientRect();
    const box = blockEl.getBoundingClientRect();
    const end = rects.length ? last.right : last.left;
    tools.style.left = Math.round(end - box.left) + 'px';
    tools.style.top = Math.round(last.top - box.top) + 'px';
    tools.style.height = Math.round(last.height) + 'px';
  }
  function headingBlockDepth(el) {
    const h = blockContentEl(el);
    const m = h && /^H([1-6])$/.exec(h.tagName);
    return m ? Number(m[1]) : null;
  }
  // The section's blocks on screen: the heading and every block after it up to
  // the next heading at its depth or shallower. Transients own no line.
  function editSectionBlocks(headEl) {
    const depth = headingBlockDepth(headEl);
    const out = [headEl];
    for (let n = headEl.nextElementSibling; n; n = n.nextElementSibling) {
      if (!n.classList.contains('ed-block')) continue;
      if (n.getAttribute('data-block-type') === 'heading' && headingBlockDepth(n) <= depth) break;
      if (n.hasAttribute('data-ed-transient')) continue;
      out.push(n);
    }
    return out;
  }
  // The clipboard copy's lists: the edit page draws list items as flat blocks,
  // so consecutive item clones become nested <ul>/<ol> again by their depth.
  function relistSectionCopy(holder) {
    holder.querySelectorAll('.ed-li-marker').forEach((m) => m.remove());
    const kids = Array.prototype.slice.call(holder.children);
    let stack = [];
    kids.forEach((k) => {
      if (k.getAttribute('data-block-type') !== 'li') { stack = []; return; }
      const depth = Number(k.getAttribute('data-indent') || 0);
      const tag = k.getAttribute('data-list-type') === 'ol' ? 'ol' : 'ul';
      while (stack.length > depth + 1) stack.pop();
      if (stack.length === depth + 1 && stack[depth].tagName.toLowerCase() !== tag) stack.pop();
      while (stack.length < depth + 1) {
        const list = document.createElement(tag);
        if (stack.length) {
          const parentList = stack[stack.length - 1];
          (parentList.lastElementChild || parentList).appendChild(list);
        } else {
          k.parentNode.insertBefore(list, k);
        }
        stack.push(list);
      }
      const li = document.createElement('li');
      const text = k.querySelector('.ed-li-text');
      if (k.getAttribute('data-task') === '1') li.appendChild(document.createTextNode(k.getAttribute('data-checked') === '1' ? '☑ ' : '☐ '));
      while (text && text.firstChild) li.appendChild(text.firstChild);
      stack[depth].appendChild(li);
      k.remove();
    });
  }
  async function copyEditSection(btn) {
    const headEl = btn.closest('.ed-block');
    if (!headEl) return;
    const els = editSectionBlocks(headEl);
    const recs = els.map((el) => pageState.blocks.find((b) => String(b.id) === el.getAttribute('data-block-id'))).filter(Boolean);
    let md = '';
    if (recs.length) {
      const last = recs[recs.length - 1];
      md = pageState.lines.slice(recs[0].startLine - 1, last.endLine).join('\n').replace(/\n+$/, '');
    }
    const h = blockContentEl(headEl);
    const title = h ? window.md2docSectionCopy.headingTitle(h) : '';
    try {
      const figures = await window.md2docSectionCopy.copySection(els, md, relistSectionCopy);
      showNotice(window.md2docSectionCopy.copiedMessage(title, figures));
    } catch (e) {
      showNotice(window.md2docSectionCopy.FAILED_MESSAGE);
    }
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    const placeFor = (e) => {
      const b = e.target && e.target.closest && e.target.closest('.ed-block[data-block-type="heading"]');
      if (b) placeSecTools(b);
    };
    document.addEventListener('mouseover', placeFor, true);
    document.addEventListener('focusin', placeFor, true);
    // Pressed like a toolbar button: the caret stays where it was.
    document.addEventListener('mousedown', (e) => {
      if (e.target && e.target.closest && e.target.closest('.sec-copy[data-edit-sec-copy]')) e.preventDefault();
    }, true);
    document.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest && e.target.closest('.sec-copy[data-edit-sec-copy]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      copyEditSection(btn).catch(showUnexpectedFailure);
    }, true);
  }

  return {
    renumberHeadingsViaMenu, buildSecTools,
  };
}

return { create };

});
