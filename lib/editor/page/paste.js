'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPagePaste` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPagePaste = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// What a paste puts where: a link, a picture, plain words at the caret, or the
// clipboard's structure as Markdown lines below it. And Ctrl+Shift+V, plain text only.
//
// Document: lines, blocks.
// Render state: reconcileOwed.
// State read: currentBurst, pendingStructure.
// State written: nothing.
// Gives: commitPastedLinesAtTransient, wirePlainPasteArming, holdPaste, routePaste, plainPasteArmed.
function create(page) {
  const {
    copyKey, pageState, docState, pasteIsAllListLines, pasteMd, showUnexpectedFailure, blockContentEl, insertTextAtCaret,
    insertBlockBelow, isTransient, isBlankRow, commitLinesAtTransient, transientTextMd, startBurst,
    endBurstWithoutResolve, ensureBurst, snapBurstIfActive, clipboardGrid, pasteGridIntoTable, insertInlineAtCaret, cleanInline, ownLine,
    pasteUrlAsLink, insertableFile, pasteHold, landAfterPaste, insertImages, waveEditorIsModal,
    inlineMd, markElement, closestMarkAncestor, splitBlockAtCaret, splitItem, splitSurfaceAtCaret, splitListItemAtCaret, armProvisionalSurface, liTextEl,
    halvesAtCaret, restoreSelection, selectionSnapshotIn, handleQuoteKeydown, isQuoteBody, quoteParaOf, quoteLiOf, focusBlockAtLineOffset,
    trackStructuralKey, typeAhead, startStructuralKey, structuralKeyFailed, closestLiBlock, listRunOf, listRunSupportsStructuralEdit,
    isListParaEl, typedInBurst, burstCommitText, asWritten, commitTypingThenStructure, commitRangeEdit,
    renderState, pendingCovers, retryThenReplay, flightSurfaceOfEvent, holdFlightEntry,
  } = page;

  // 追加 2: Ctrl+Shift+V arms a plain-text-only paste for the NEXT paste
  // event. A ClipboardEvent carries no modifier state of its own, so the
  // intent has to be captured on the keystroke that produced it.
  let plainPasteArmed = false;

  // ── 追加 2: paste ──────────────────────────────────────────────────────
  // Reads a real DataTransfer into the plain { 'mime/type': string | Blob }
  // shape paste-md.js's pickPayload() documents. Only ONE image flavour is
  // taken: pickPayload picks the first it finds anyway, and a clipboard can
  // carry several encodings of the same bitmap.
  function clipboardItemsOf(dt) {
    const items = {};
    if (!dt) return items;
    try { items['text/plain'] = dt.getData('text/plain') || ''; } catch (err) { items['text/plain'] = ''; }
    try { items['text/html'] = dt.getData('text/html') || ''; } catch (err) { items['text/html'] = ''; }
    const files = dt.files ? Array.prototype.slice.call(dt.files) : [];
    for (let i = 0; i < files.length; i += 1) {
      // This map is keyed by MIME, and a .drawio has no MIME at all, so a
      // diagram pasted as a FILE goes under the fixed 'file' key that
      // pickPayload() also looks at. The key is a protocol constant between
      // these two modules -- the RULE for which files are insertable stays
      // in insertableFile() alone, so paste-md.js never grows a second
      // opinion about extensions.
      if (files[i] && insertableFile(files[i])) {
        const mime = String(files[i].type || '');
        items[mime.indexOf('image/') === 0 ? mime : 'file'] = files[i];
        break;
      }
    }
    return items;
  }

  // A converted payload that is ONE line carrying no markdown syntax at all
  // is indistinguishable from the plain-text paste this editor has always
  // done — and that case (copy a word or a phrase out of a browser, paste it
  // mid sentence) must keep landing at the caret rather than becoming a new
  // block. Anything else is real structure and takes the source path.
  //
  // The test is split in two because markdown's characters are NOT all alike.
  // The first cut used one character class for both kinds and put '-', '#'
  // and '!' in it — which re-introduced exactly the regression this test
  // exists to prevent, since 'e-mail', 'state-of-the-art' and 'Hello!' are
  // ordinary prose that would have become new paragraph blocks. Those three
  // only begin a construct at LINE POSITION, so they belong in the
  // start-anchored test, not the anywhere test. ('![' is still caught: the
  // '[' is in the anywhere class.)
  const TOOLBAR_INLINE_UNSAFE_RE = /[*_`~\[\]<>|\\]/;
  const TOOLBAR_BLOCK_START_RE =
    /^(?: {4}|\t|#{1,6}(?:\s|$)|[-*+][ \t]|\d+[.)][ \t]|>|`{3}|~{3}|-{3}|={3})/;
  function isInlineSafePaste(md) {
    if (md === '' || md.indexOf('\n') !== -1) return false;
    if (TOOLBAR_INLINE_UNSAFE_RE.test(md)) return false;
    return !TOOLBAR_BLOCK_START_RE.test(md);
  }

  // True when a paste carries any flavour at all. See handleArmedPaste() for
  // why an empty one must be ignored before the plain-paste arming is read.
  function pasteCarriesSomething(items) {
    return Object.keys(items).some((k) => (
      typeof items[k] === 'string' ? items[k] !== '' : !!items[k]));
  }

  // Plain words at the caret. One link or one picture written as Markdown, and
  // nothing else, is that link or picture, as it is when typed (not Ctrl+Shift+V).
  function putWords(words, surface, plainOnly) {
    const at = window.getSelection().anchorNode;
    const bare = plainOnly || closestMarkAncestor(at, 'CODE', surface) || closestMarkAncestor(at, 'A', surface);
    const mark = bare ? null : inlineMd.pastedInlineMark(words);
    const el = mark && markElement(mark);
    if (!el) { insertTextAtCaret(words); return; }
    const [, lead, trail] = /^(\s*)[^]*?(\s*)$/.exec(words);
    const frag = document.createDocumentFragment();
    frag.appendChild(el);
    if (lead) insertTextAtCaret(lead);
    insertInlineAtCaret(frag);
    if (trail) insertTextAtCaret(trail);
  }

  function handleArmedPaste(dt, editEl) {
    const items = clipboardItemsOf(dt);
    const carriesSomething = pasteCarriesSomething(items);
    // An EMPTY paste is not the paste the gesture asked for, and must not
    // consume the Ctrl+Shift+V arming. MEASURED in headless Chromium: the
    // Ctrl+Shift+V keystroke ITSELF dispatches a paste event carrying no
    // flavours at all (`types: []`, `getData('text/plain') === ''`) before
    // any real clipboard content arrives. Consuming `plainPasteArmed` there
    // disarmed the very paste the user had just asked to be plain — the
    // gesture silently degraded to a normal rich paste. Returning early also
    // saves an insertTextAtCaret('') that would snapshot the burst for a
    // no-op edit.
    if (!carriesSomething) return;
    // v3.18.1 K11: a paste is input, and the listener cancels its event, so no
    // beforeinput follows to open the burst. Measured on 6481440: Ctrl+S on an
    // untouched paragraph, Ctrl+V — on screen, never in the file.
    ensureBurst(editEl);
    const plainOnly = plainPasteArmed;
    plainPasteArmed = false;
    // v3.15.0 T5 (D16): a URL pasted over a selection links it, whatever else
    // the clipboard carries (a web copy brings text/html, which would
    // otherwise become a block).
    if (pasteUrlAsLink(editEl, dt, plainOnly)) return;
    if (!plainOnly && (pasteWords(editEl, items['text/html']) || pasteParts(editEl, items['text/html']))) return;
    const payload = pasteMd
      ? pasteMd.pickPayload(items, plainOnly, docState.lines, copyKey)
      : { kind: 'text', value: dt ? dt.getData('text/plain') : '' };
    if (payload.kind === 'image') {
      insertImages([payload.blob], editEl.closest('.ed-block'), pasteHold());
      return;
    }
    if (payload.kind === 'inline') {
      snapBurstIfActive(editEl, 'paste-pre');
      clearInQuote(editEl);
      insertInlineAtCaret(payload.value);
      snapBurstIfActive(editEl, 'paste');
      return;
    }
    if (payload.kind === 'markdown') {
      const md = String(payload.value == null ? '' : payload.value).replace(/\r\n?/g, '\n');
      if (md.trim() === '') return;
      // Words with a subscript or a superscript and no other mark are words too.
      const scripts = /<su[bp]\b/i.test(items['text/html'] || '') &&
        isInlineSafePaste(md.replace(/<\/?su[bp]>|[~^]/g, '')) ? pasteMd.lineHtml(items['text/html']) : null;
      if (scripts !== null) {
        snapBurstIfActive(editEl, 'paste-pre');
        clearInQuote(editEl);
        insertInlineAtCaret(scripts, pasteMd.isOwnCopy(items['text/html'], copyKey));
        snapBurstIfActive(editEl, 'paste');
        return;
      }
      if (isInlineSafePaste(md)) {
        snapBurstIfActive(editEl, 'paste-pre');
        clearInQuote(editEl);
        insertTextAtCaret(md);
        snapBurstIfActive(editEl, 'paste');
        return;
      }
      // Landed as SOURCE below the caret's block, never spliced into the
      // WYSIWYG DOM: that is what guarantees it passes through
      // commitBlockInsertion()/replaceLines() and therefore through
      // serializeBlocks()'s existing gates, instead of arriving as a pile of
      // foreign nodes the serializer would have to make sense of afterwards.
      if (waitsForHeld(editEl)) return;
      const pastedLines = md.split('\n');
      // v3.14.0 T5: in a transient the pasted blocks replace it (after its
      // own text, if any) as one op.
      const hostBlock = editEl.closest('.ed-block');
      if (pasteOverSelection(editEl, hostBlock, items['text/html'], pastedLines)) return;
      if (hostBlock && (isTransient(hostBlock) || isBlankRow(hostBlock))) {
        pasteBlocks(() => commitPastedLinesAtTransient(hostBlock, pastedLines, pasteHold()));
        return;
      }
      pasteBlocks(() => insertBlockBelow(hostBlock, 'paragraph',
        { lines: pastedLines, tight: pasteIsAllListLines(pastedLines), caret: pasteHold() }));
      return;
    }
    const words = wordsOf(payload.value);
    if (!pasteParagraphs(editEl, words)) insertWords(editEl, words, plainOnly);
  }
  // What is typed and pressed next waits for where it leaves the caret.
  function pasteBlocks(run) { trackStructuralKey(typeAhead(run, 'key')).catch(showUnexpectedFailure); }
  function insertWords(editEl, words, plainOnly) {
    snapBurstIfActive(editEl, 'paste-pre');
    clearInQuote(editEl);
    putWords(words, editEl, plainOnly);
    snapBurstIfActive(editEl, 'paste');
  }

  // Words that go in the line at the caret, with their marks: part of a line copied
  // here, as it was, and any copy that is one paragraph. A whole heading stays a
  // heading, except where one was emptied, or an item. Returns whether the paste is done.
  function pasteWords(editEl, html) {
    const host = editEl.closest('.ed-block');
    if (!html || !host) return false;
    const own = ownLine(html);
    if (!own && /data-md2doc-source=/.test(html)) return false; // whole blocks, copied as blocks
    const empty = editEl.textContent.replace(/[\s\u200b]/g, '') === '' && !editEl.querySelector('img, input');
    const newLine = isTransient(host) || isBlankRow(host);
    const takesHeading = empty && !newLine && host.getAttribute('data-block-type') !== 'paragraph';
    if (own ? own.heading && !takesHeading : empty && newLine) return false;
    const line = own ? own.nodes : pasteMd.lineHtml(html, takesHeading);
    if (line === null || (!own && isInlineSafePaste(pasteMd.htmlToMarkdown(html).trim()))) return false;
    snapBurstIfActive(editEl, 'paste-pre');
    clearInQuote(editEl);
    insertInlineAtCaret(line, pasteMd.isOwnCopy(html, copyKey));
    snapBurstIfActive(editEl, 'paste');
    return true;
  }

  // Several paragraphs, or blocks that begin or end with one: the first goes on from the
  // text before the caret and the last goes on in the text behind it. Paragraphs alone go
  // where plain ones do; with other blocks among them, in a paragraph or a heading.
  // Returns whether the paste is done.
  function pasteParts(editEl, html) {
    const host = editEl.closest('.ed-block');
    if (!html || !host || /data-md2doc-source=/.test(html)) return false;
    const blocks = pasteMd.blocksHtml(html);
    if (!blocks || blocks.length < 2) return false;
    const mine = pasteMd.isOwnCopy(html, copyKey);
    const nodesOf = (b) => cleanInline(new DOMParser().parseFromString(b.line, 'text/html').body, mine);
    if (blocks.every((b) => b.line !== null)) {
      if (pasteParas(editEl, blocks.map(nodesOf))) return true;
      if (!retried) return false;
      insertWords(editEl, blocks.map((b) => nodesOf(b).textContent).join('\n'), true);
      return true;
    }
    const burst = pageState.currentBurst;
    const [first, last] = [blocks[0], blocks[blocks.length - 1]];
    if (first.line === null && last.line === null) return false;
    if (!burst || burst.transient || isBlankRow(host) || isListParaEl(host) || closestLiBlock(editEl) || isQuoteBody(editEl)) return false;
    if (inlineMd.serializeInline(editEl).unsupported.length) return false;
    const middle = blocks.slice(first.line === null ? 0 : 1, last.line === null ? blocks.length : -1);
    const lines = middle.length ? pasteMd.htmlToMarkdown(middle.map((b) => b.html).join('\n'), docState.lines).trim().split('\n') : [];
    if (waitsForHeld(editEl)) return true;
    startStructuralKey();
    trackStructuralKey(pasteBetween(burst, editEl, lines, pasteHold(),
      { first: first.line === null ? null : nodesOf(first), last: last.line === null ? null : nodesOf(last) })).catch(structuralKeyFailed);
    return true;
  }

  // Formatted content pasted over selected words takes their place. Words of one
  // paragraph go in the line; blocks go between what stood before the selection
  // and what stood after it, in one step to undo. In an item or a quote, which
  // blocks land below, the words are taken out and the blocks go there as ever.
  // Returns whether the paste is done.
  function pasteOverSelection(editEl, host, html, pastedLines) {
    const sel = window.getSelection();
    const burst = pageState.currentBurst;
    if (!host || !burst || !sel.rangeCount || sel.isCollapsed) return false;
    const r = sel.getRangeAt(0);
    if (!editEl.contains(r.startContainer) || !editEl.contains(r.endContainer)) return false;
    const line = pasteMd.lineHtml(html);
    if (line !== null) {
      snapBurstIfActive(editEl, 'paste-pre');
      clearInQuote(editEl);
      insertInlineAtCaret(line, pasteMd.isOwnCopy(html, copyKey));
      snapBurstIfActive(editEl, 'paste');
      return true;
    }
    if (isListParaEl(host)) return false; // refused, and then nothing is taken out
    const li = closestLiBlock(editEl);
    if (li && !listRunSupportsStructuralEdit(listRunOf(li), null, { columnOnly: true })) return false;
    if (!li && !isQuoteBody(editEl) && !burst.transient && !isBlankRow(host)) {
      startStructuralKey();
      trackStructuralKey(pasteBetween(burst, editEl, pastedLines, pasteHold())).catch(structuralKeyFailed);
      return true;
    }
    snapBurstIfActive(editEl, 'paste-pre');
    clearInQuote(editEl);
    window.getSelection().getRangeAt(0).deleteContents();
    snapBurstIfActive(editEl, 'paste');
    return false;
  }

  // `ends`: the paragraphs the paste begins and ends with, which join the text around it.
  async function pasteBetween(burst, editEl, pastedLines, hold, ends) {
    const rec = docState.blocks.find((b) => b.id === burst.blockId);
    if (!rec) return;
    const sel = window.getSelection();
    const r = sel.getRangeAt(0).cloneRange();
    const typed = typedInBurst(burst);
    const [before, caret] = [editEl.innerHTML, selectionSnapshotIn(editEl)];
    if (ends) {
      if (ends.first) insertInlineAtCaret(ends.first); else insertTextAtCaret('');
      r.setStart(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
      r.collapse(true);
      if (ends.last) insertInlineAtCaret(ends.last);
    }
    const half = (toStart, side) => {
      const at = r.cloneRange();
      at.collapse(toStart);
      sel.removeAllRanges();
      sel.addRange(at);
      return halvesAtCaret(editEl)[side];
    };
    const left = half(true, 'left');
    const right = half(false, 'right');
    if (ends) { // drawn when it is written; until then, and if it cannot be, as it was
      editEl.innerHTML = before;
      if (caret && caret.anchor !== null) restoreSelection(editEl, caret.anchor, caret.focus);
    }
    const said = (el) => el.textContent.trim() || el.querySelector('img');
    const parts = [said(left) ? burstCommitText(burst, left) : null,
      said(right) ? inlineMd.escapeBlockStarts(inlineMd.serializeInline(right).md) : null];
    // The words kept are spelled as the file has them; the pasted lines are not touched.
    const kept = asWritten(rec.startLine, rec.endLine, parts.filter((t) => t !== null).join('\n\n')).split('\n');
    const cut = parts[0] === null ? 0 : parts[0].split('\n').length;
    const above = kept.slice(0, cut);
    const below = parts[1] === null ? [] : kept.slice(cut ? cut + 1 : 0);
    const text = [above, pastedLines, below].filter((x) => x.length).map((x) => x.join('\n')).join('\n\n');
    const from = rec.startLine + (cut ? cut + 1 : 0);
    const oldRange = [rec.startLine, rec.endLine];
    const lastLine = ends && ends.last ? rec.startLine + text.split('\n').length - below.length : null;
    endBurstWithoutResolve();
    const ok = await commitTypingThenStructure({ typed, oldRange,
      commit: (state) => commitRangeEdit(state, state.blocks.find((b) => b.id === rec.id).startLine,
        state.blocks.find((b) => b.id === rec.id).endLine, text),
      lineMap: { ids: { [rec.id]: rec.startLine }, provisional: lastLine || from },
      pending: { surfaces: [editEl], serialize: () => ({ text: burstCommitText(burst, editEl), lineMap: { ids: { [rec.id]: rec.startLine } } }) } });
    if (ok && lastLine) landIn(lastLine, lengthOf(ends.last));
    else if (ok) await landAfterPaste(from, pastedLines, hold);
  }

  // A selection in a quote can reach the next paragraph or item without taking
  // any of its text (a triple click does): it ends with the text it holds.
  // One that does take text of two is the browser's own deletion, which joins
  // them as Backspace does. Deleting either as a range left the caret between
  // two paragraphs, where what is typed was never written.
  const quotePartOf = (editEl, at) => quoteLiOf(editEl, at) || quoteParaOf(editEl, at);
  function clearInQuote(editEl) {
    if (!isQuoteBody(editEl)) return;
    const sel = window.getSelection();
    const r = sel.getRangeAt(0).cloneRange();
    const first = quotePartOf(editEl, r.startContainer);
    if (r.collapsed || !first || first === quotePartOf(editEl, r.endContainer)) return;
    const walker = document.createTreeWalker(editEl, NodeFilter.SHOW_TEXT);
    let last = null;
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      const from = t === r.startContainer ? r.startOffset : 0;
      const to = t === r.endContainer ? r.endOffset : t.data.length;
      if (r.intersectsNode(t) && t.data.slice(from, to).trim()) last = [t, to];
    }
    if (last && quotePartOf(editEl, last[0]) === first) {
      r.setEnd(last[0], last[1]);
      sel.removeAllRanges();
      sel.addRange(r);
    } else document.execCommand('delete');
  }

  // ── plain text of several paragraphs ───────────────────────────────────
  // The clipboard's words without the line ends around them: Windows programs
  // end what they copy with one, and it drew an empty line after the words.
  function wordsOf(value) {
    const text = String(value == null ? '' : value).replace(/\r\n?/g, '\n');
    return text.trim() === '' ? text : text.replace(/^(?:[ \t]*\n)+|(?:\n[ \t]*)+$/g, '');
  }

  // Text with an empty line in it is more than one paragraph: at the caret, the
  // words up to the first empty line, and each paragraph after it in a block of
  // its own, as if Enter had been pressed between them. One step to undo.
  // false when this place takes no second paragraph (the words go in as one).
  function pasteParagraphs(editEl, words) {
    return pasteParas(editEl, words.split(/\n(?:[ \t]*\n)+/).map((p) => p.trim()).filter(Boolean));
  }
  // Blocks pasted while an earlier write is held wait for its retry, as a
  // structural key does; nothing of the paste is done before that. Refused again,
  // the paragraphs are still put on the screen and held with the rest (the text
  // that is itself held takes them as words); other blocks are not pasted, and
  // the card says that nothing was written. True: the paste is not to go on.
  let clip = null;      // { dt, plainOnly }: the paste routePaste() is doing
  let retried = false;  // its retry failed
  function waitsForHeld(editEl) {
    if (!(pageState.pendingStructure || renderState.reconcileOwed)) return false;
    if (retried) return true;
    const { plainOnly } = clip;
    const dt = snapshotClipboard(clip.dt);
    retryThenReplay({ kind: 'paste', dt, plainOnly }, editEl, () => {
      if (!editEl.isConnected || !pageState.pendingStructure) return;
      retried = true;
      plainPasteArmed = plainOnly;
      try { routePaste(editEl, dt); } finally { retried = false; }
    });
    return true;
  }

  // `paras`: words, or their nodes with their marks.
  function pasteParas(editEl, paras) {
    const burst = pageState.currentBurst;
    // The retry that failed ended the burst of an item it reads; an item needs none.
    if (paras.length < 2 || ((!burst || burst.editEl !== editEl) && !(retried && closestLiBlock(editEl)))) return false;
    const sel = window.getSelection();
    if (!sel.rangeCount) return false;
    const r = sel.getRangeAt(0);
    if (!editEl.contains(r.startContainer) || !editEl.contains(r.endContainer)) return false;
    if (isQuoteBody(editEl)) return pasteParasInQuote(editEl, paras, burst);
    if (waitsForHeld(editEl)) {
      if (!retried) return true;
      if (!closestLiBlock(editEl) && (burst.transient || pendingCovers(editEl))) return false;
    }
    const li = closestLiBlock(editEl);
    if (!li && inlineMd.serializeInline(editEl).unsupported.length) return false;
    let going;
    if (li) {
      const run = listRunOf(li);
      if (!run.length || !listRunSupportsStructuralEdit(run, li, { carriesOthers: true })) return false;
      going = pasteParasInItem(li, paras);
    } else {
      const host = editEl.closest('.ed-block');
      going = burst.transient || isBlankRow(host) ? pasteParasInEmptyLine(host, editEl, paras)
        : pasteParasInText(burst, host, editEl, paras);
    }
    startStructuralKey();
    trackStructuralKey(going).catch(structuralKeyFailed);
    return true;
  }

  // The caret behind the pasted words, unless the writer has gone to a field meanwhile.
  function landIn(line, at) {
    const a = document.activeElement;
    if (!a || a === document.body || a.closest('.content')) focusBlockAtLineOffset(line, at);
  }

  // The words of `paras` around the caret, the last first: each goes in at the
  // caret and is split off with what stands after it, so the space the text had
  // there stays. `split` answers the surface it made. Returns them in order,
  // with the caret after the pasted words.
  const putPara = (p) => (typeof p === 'string' ? insertTextAtCaret(p) : insertInlineAtCaret(p));
  function spreadParas(paras, split) {
    const sel = window.getSelection();
    const caretAt = (range) => { sel.removeAllRanges(); sel.addRange(range); };
    putPara(paras[0]);
    const made = [];
    for (let i = paras.length - 1; i > 0; i -= 1) {
      const seam = sel.getRangeAt(0).cloneRange();
      putPara(paras[i]);
      caretAt(seam);
      made.unshift(split());
      caretAt(seam);
    }
    return made;
  }
  const lengthOf = (para) => (typeof para === 'string' ? para.replace(/\n/g, '') : para.textContent).length;
  function spreadArmed(paras, split) {
    const made = spreadParas(paras, split);
    made.forEach(armProvisionalSurface);
    const n = lengthOf(paras[paras.length - 1]);
    restoreSelection(made[made.length - 1], n, n);
    return made;
  }

  async function pasteParasInText(burst, host, editEl, paras) {
    const line = await splitBlockAtCaret(burst, editEl, host,
      () => spreadArmed(paras, () => splitSurfaceAtCaret(editEl)));
    if (line) landIn(line, lengthOf(paras[paras.length - 1]));
  }

  async function pasteParasInItem(li, paras) {
    const res = splitItem(li, () => {
      const made = spreadArmed(paras, () => liTextEl(splitListItemAtCaret(li)));
      return made[made.length - 1].closest('.ed-block');
    });
    if (res && await res.committed === true) landIn(res.line, lengthOf(paras[paras.length - 1]));
  }

  // An empty line (or the text typed in one that is not in the file yet): all
  // of it is written at once, and nothing is drawn before that.
  async function pasteParasInEmptyLine(host, editEl, paras) {
    const before = editEl.innerHTML;
    const sel = window.getSelection();
    putPara(paras[0]);
    const seam = sel.getRangeAt(0).cloneRange();
    putPara(paras[paras.length - 1]);
    sel.removeAllRanges();
    sel.addRange(seam);
    const h = halvesAtCaret(editEl);
    const between = paras.slice(1, -1).map((p) => {
      const el = document.createElement('p');
      if (typeof p !== 'string') el.appendChild(p.cloneNode(true));
      else p.split('\n').forEach((t, i) => { if (i) el.appendChild(document.createElement('br')); el.append(t); });
      return el;
    });
    const texts = [h.left].concat(between, [h.right])
      .map((el) => inlineMd.escapeBlockStarts(inlineMd.serializeInline(el).md));
    endBurstWithoutResolve();
    const all = texts.join('\n\n').split('\n');
    const res = await commitLinesAtTransient(host, all, { text: true });
    if (res.superseded) return;
    if (res.ok) {
      const last = texts[texts.length - 1].split('\n').length;
      landIn(res.newStartLine + all.length - last, lengthOf(paras[paras.length - 1]));
      return;
    }
    if (!editEl.isConnected || pageState.currentBurst) return;
    editEl.innerHTML = before;
    startBurst(editEl);
  }

  // A quote's paragraphs are all in its one surface: Enter's own split, with
  // the steps in between left out of the burst's history.
  function pasteParasInQuote(editEl, paras, burst) {
    if (!quotePartOf(editEl, window.getSelection().getRangeAt(0).startContainer)) return false;
    snapBurstIfActive(editEl, 'paste-pre');
    clearInQuote(editEl);
    burst.oneStep = true;
    try {
      const made = spreadParas(paras, () => {
        handleQuoteKeydown({ key: 'Enter', preventDefault() {} }, editEl);
        return quotePartOf(editEl, window.getSelection().getRangeAt(0).startContainer);
      });
      const n = lengthOf(paras[paras.length - 1]);
      restoreSelection(made[made.length - 1], n, n);
    } finally { burst.oneStep = false; }
    snapBurstIfActive(editEl, 'paste');
    return true;
  }

  function wirePlainPasteArming() {
    // Capture phase: this only records intent, and must do so before any
    // other keydown handler can preventDefault() its way past it.
    document.addEventListener('keydown', (e) => {
      if (waveEditorIsModal()) return;
      plainPasteArmed = !!((e.ctrlKey || e.metaKey) && e.shiftKey &&
        (e.key === 'v' || e.key === 'V'));
    }, true);
  }

  // Block markdown (a pasted structure, a dropped or picked image) replaces
  // the transient: its own text first when it has some, a blank line, then
  // `pastedLines` — all one commit, one op. The caret ends at the end of the
  // last inserted block. Returns whether the commit landed.
  async function commitPastedLinesAtTransient(el, pastedLines, caret) {
    const surface = blockContentEl(el);
    try {
      return await commitPastedLinesAtTransientBody(el, pastedLines, surface, caret);
    } catch (e) {
      // Fix round 1 (I1): a throw must not leave the typed text on screen with
      // no burst to commit it (R32). The burst is restarted and the card shown.
      if (el.isConnected && surface && !pageState.currentBurst) startBurst(surface);
      showUnexpectedFailure(e);
      return false;
    }
  }
  async function commitPastedLinesAtTransientBody(el, pastedLines, surface, caret) {
    const text = transientTextMd(el);
    const all = (text ? text.split('\n').concat(['']) : []).concat(pastedLines);
    // The text is committed here, with the paste; the burst that holds it must
    // not resolve it a second time when the render detaches the surface (the
    // focusout that raises runs before applyFullRender() clears the burst —
    // MEASURED in Chromium: the typed text was written twice).
    if (pageState.currentBurst && pageState.currentBurst.blockEl === el) endBurstWithoutResolve();
    const res = await commitLinesAtTransient(el, all);
    if (res.superseded) return true;
    if (!res.ok) {
      if (el.isConnected && surface && !pageState.currentBurst) startBurst(surface);
      return false;
    }
    if (caret) await landAfterPaste(res.newStartLine, all, caret);
    return true;
  }

  function snapshotClipboard(dt) {
    const data = {};
    ['text/plain', 'text/html'].forEach((k) => {
      try { data[k] = dt ? dt.getData(k) || '' : ''; } catch (err) { data[k] = ''; }
    });
    const files = dt && dt.files ? Array.prototype.slice.call(dt.files) : [];
    return { files, types: Object.keys(data).filter((k) => data[k]), getData: (k) => data[k] || '' };
  }
  // While a write is out, or a press at work: kept with the keys, and pasted in its turn.
  function holdPaste(e) {
    const surface = flightSurfaceOfEvent(e);
    if (!surface) return false;
    e.preventDefault();
    holdFlightEntry(surface, { kind: 'paste', dt: snapshotClipboard(e.clipboardData || window.clipboardData), plainOnly: plainPasteArmed });
    plainPasteArmed = false;
    return true;
  }
  function routePaste(target, dt) {
    clip = { dt, plainOnly: plainPasteArmed };
    const cellEl = target.closest('.ed-wys-cell');
    if (cellEl) {
      // v3.15.0 T5 (D16): the same in a table cell.
      // An empty paste (Ctrl+Shift+V's own keystroke can dispatch one first)
      // is ignored before it can consume the plain-paste arming, exactly as in
      // handleArmedPaste().
      if (!pasteCarriesSomething(clipboardItemsOf(dt))) return;
      ensureBurst(cellEl); // v3.18.1 K13
      const plainOnly = plainPasteArmed;
      plainPasteArmed = false;
      if (pasteUrlAsLink(cellEl, dt, plainOnly)) return;
      const grid = dt ? clipboardGrid(dt, plainOnly) : null;
      // One cell alone is its words, at the caret.
      const one = grid && grid.length === 1 && grid[0].length === 1 && !pageState.currentBurst.cellRange;
      if (grid && !one && pasteGridIntoTable(cellEl, grid)) return;
      snapBurstIfActive(cellEl.closest('table'), 'paste-pre');
      const rich = !one || plainOnly ? null : grid[0][0].nodeType ? grid[0][0] : pasteMd.loneInline(dt.getData('text/html'));
      const lines = grid || plainOnly || !dt ? null : pasteMd.cellHtml(dt.getData('text/html'));
      if (rich || lines) insertInlineAtCaret(rich || lines, pasteMd.isOwnCopy(dt.getData('text/html'), copyKey));
      else putWords(one ? grid[0][0] : dt ? wordsOf(dt.getData('text/plain')) : '', cellEl, plainOnly);
      snapBurstIfActive(cellEl.closest('table'), 'paste');
      return;
    }
    const editEl = target.closest('.ed-wys-armed');
    if (!editEl) return;
    // v3.29.0 (2A): a footnote's text takes plain text on one line, as a
    // table cell does: no block can be pasted into it.
    if (editEl.closest('.ed-block[data-block-type="footnoteDef"]')) {
      const plain = dt ? String(dt.getData('text/plain') || '') : '';
      if (!plain) return;
      ensureBurst(editEl);
      snapBurstIfActive(editEl, 'paste-pre');
      putWords(plain.replace(/\s*[\r\n]+\s*/g, ' '), editEl, plainPasteArmed);
      snapBurstIfActive(editEl, 'paste');
      return;
    }
    // v3.1.0 追加 2: paste-md.js decides what the clipboard actually holds
    // (text/html -> markdown, an image, or plain text) and this routes the
    // answer. The TABLE-CELL branch above takes words with their marks and no
    // block: a cell cannot host one.
    handleArmedPaste(dt, editEl);
  }

  return {
    commitPastedLinesAtTransient, wirePlainPasteArming, holdPaste, routePaste,
    get plainPasteArmed() { return plainPasteArmed; },
    set plainPasteArmed(v) { plainPasteArmed = v; },
  };
}

return { create };

});
