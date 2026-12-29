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
// State read: currentBurst.
// State written: nothing.
// Gives: commitPastedLinesAtTransient, wirePlainPasteArming, snapshotClipboard, routePaste, plainPasteArmed.
function create(page) {
  const {
    pageState, pasteIsAllListLines, pasteMd, showUnexpectedFailure, blockContentEl, insertTextAtCaret,
    insertBlockBelow, isTransient, isBlankRow, commitLinesAtTransient, transientTextMd, startBurst,
    endBurstWithoutResolve, ensureBurst, snapBurstIfActive, clipboardGrid, pasteGridIntoTable,
    pasteUrlAsLink, insertableFile, pasteHold, landAfterPaste, insertImages, waveEditorIsModal,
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
    const payload = pasteMd
      ? pasteMd.pickPayload(items, plainOnly)
      : { kind: 'text', value: dt ? dt.getData('text/plain') : '' };
    if (payload.kind === 'image') {
      insertImages([payload.blob], editEl.closest('.ed-block'), pasteHold());
      return;
    }
    if (payload.kind === 'markdown') {
      const md = String(payload.value == null ? '' : payload.value).replace(/\r\n?/g, '\n');
      if (md.trim() === '') return;
      if (isInlineSafePaste(md)) {
        snapBurstIfActive(editEl, 'paste-pre');
        insertTextAtCaret(md);
        snapBurstIfActive(editEl, 'paste');
        return;
      }
      // Landed as SOURCE below the caret's block, never spliced into the
      // WYSIWYG DOM: that is what guarantees it passes through
      // commitBlockInsertion()/replaceLines() and therefore through
      // serializeBlocks()'s existing gates, instead of arriving as a pile of
      // foreign nodes the serializer would have to make sense of afterwards.
      const pastedLines = md.split('\n');
      // v3.14.0 T5: in a transient the pasted blocks replace it (after its
      // own text, if any) as one op.
      const hostBlock = editEl.closest('.ed-block');
      if (hostBlock && (isTransient(hostBlock) || isBlankRow(hostBlock))) {
        commitPastedLinesAtTransient(hostBlock, pastedLines, pasteHold());
        return;
      }
      insertBlockBelow(hostBlock, 'paragraph',
        { lines: pastedLines, tight: pasteIsAllListLines(pastedLines), caret: pasteHold() });
      return;
    }
    snapBurstIfActive(editEl, 'paste-pre');
    insertTextAtCaret(payload.value || '');
    snapBurstIfActive(editEl, 'paste');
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
  function routePaste(target, dt) {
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
      const grid = dt ? clipboardGrid(dt) : null;
      if (grid && pasteGridIntoTable(cellEl, grid)) return;
      snapBurstIfActive(cellEl.closest('table'), 'paste-pre');
      insertTextAtCaret(dt ? dt.getData('text/plain') : '');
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
      insertTextAtCaret(plain.replace(/\s*[\r\n]+\s*/g, ' '));
      snapBurstIfActive(editEl, 'paste');
      return;
    }
    // v3.1.0 追加 2: paste-md.js decides what the clipboard actually holds
    // (text/html -> markdown, an image, or plain text) and this routes the
    // answer. The TABLE-CELL branch above deliberately keeps its plain-text
    // behaviour: a cell cannot host a block, and a converted markdown table
    // pasted into one cell would be a nested structure the serializer has no
    // way to represent.
    handleArmedPaste(dt, editEl);
  }

  return {
    commitPastedLinesAtTransient, wirePlainPasteArming, snapshotClipboard, routePaste,
    get plainPasteArmed() { return plainPasteArmed; },
    set plainPasteArmed(v) { plainPasteArmed = v; },
  };
}

return { create };

});
