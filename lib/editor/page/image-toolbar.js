'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageImageToolbar` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageImageToolbar = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The image toolbar: 替換, 替代文字, 圖說 and 刪除 over a picture's corner, by pointer
// or by keyboard.
//
// Render state: blocksCommits, reconcileEpoch.
// State read: gutterMenuBlockEl, blockSelection.
// State written: nothing.
// Gives: IMGTB_INSET_PX, IMGTB_HIDE_MS, imgTb, imgTbInput, imgTbBlock, imgTbAlt, imgTbAltDraft,
//   isImageBlock, isRasterImageFile, hideImageToolbar, reconcileImageToolbar, applyImageEdit,
//   replaceImageIn, openImageToolbarByKeyboard.
function create(page) {
  const {
    pageState, renderState, ED, inlineMd, switchAwayFrom, setDirty, showError, showNotice, showUnexpectedFailure,
    commitFencedRangeAndRender, blockContentEl, ownsOpenSession,
    structureGesture, deleteBlockViaGutter, applySelectionClasses, setBlockSelection, clearBlockSelection, blockRecOf,
    blockSourceOf, captureBlockIdentity, DROPPED_GESTURE_MESSAGE, settleCommits, settledGestureBlock,
    blockElByIdentity, refindBlock, toolbarTopInset, uploadImageBlob, markdownImageDest,
    openImagePicker, captionPictureBelow, waveEditorIsModal, typeAhead,
  } = page;

  // ── v3.17.0 T7: the image toolbar (D16, D18) ──────────────────────────
  //
  // A paragraph that is one image and nothing else (isImageBlock) gets 替換,
  // 替代文字 and 刪除 while the pointer is over it: a fixed singleton on
  // document.body, never inside .content, 8 px inside the image's top-left,
  // the link card's look. It goes 300 ms after the pointer leaves both the
  // image block and itself, and at once on scroll, resize and render. Every
  // press on it calls preventDefault() on mousedown (the edit keeps focus)
  // except the alt-text input, which takes it. 替換 and 替代文字 rewrite
  // only the destination or the brackets of the one source line
  // (inlineMd.rewriteImage, D17), as one op each; 刪除 is the block's own
  // delete. A click on the picture itself still opens the lightbox: the
  // toolbar sits over the image's corner, it does not change the click
  // routing.
  const IMGTB_INSET_PX = 8;
  const IMGTB_HIDE_MS = 300;
  const IMGTB_NOT_RASTER_MESSAGE = '只能用圖片檔替換';
  const imgTb = document.createElement('div');
  imgTb.className = 'ed-imgtb';
  imgTb.hidden = true;
  const imgTbButtons = document.createElement('div');
  imgTbButtons.className = 'ed-imgtb-btns';
  imgTb.appendChild(imgTbButtons);
  function addImgTbButton(label, extraClass, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ed-imgtb-btn' + (extraClass ? ' ' + extraClass : '');
    b.textContent = label;
    b.tabIndex = -1; // 0 only while the toolbar is open by keyboard (A1)
    b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
    imgTbButtons.appendChild(b);
    return b;
  }
  const imgTbInput = document.createElement('input');
  imgTbInput.type = 'text';
  imgTbInput.className = 'ed-imgtb-input';
  imgTbInput.placeholder = '替代文字';
  imgTbInput.setAttribute('aria-label', '替代文字');
  imgTbInput.hidden = true;
  imgTb.appendChild(imgTbInput);
  document.body.appendChild(imgTb);
  let imgTbBlock = null;      // the .ed-block the toolbar is drawn for
  let imgTbHideTimer = null;
  let imgTbAlt = null;        // { identity, original } while the input is showing
  // v3.17.3 A1: opened from a selected image block with Enter. The buttons are
  // then in the Tab order (tabindex 0), the toolbar stays until Esc or focus
  // leaves it, and it is repositioned on scroll instead of hidden.
  let imgTbKeyboard = false;
  // v3.17.3 A2: alt text typed and not applied when the image left the
  // viewport and the field went away; the next 替代文字 on the same source
  // starts from it. { source, value } or null.
  let imgTbAltDraft = null;

  // An image block: a paragraph whose source is one image (D16) and whose
  // rendered content is exactly one img. .drawio / .xml / .vsdx keep their own flow.
  function isImageBlock(blockEl) {
    if (!blockEl || typeof blockEl.getAttribute !== 'function' || !inlineMd ||
        typeof inlineMd.parseImageParagraph !== 'function' ||
        blockEl.getAttribute('data-block-type') !== 'paragraph') return false;
    const rec = blockRecOf(blockEl);
    if (!rec || rec.endLine < rec.startLine) return false;
    const parsed = inlineMd.parseImageParagraph(blockSourceOf(rec));
    if (!parsed || /\.(drawio|xml|vsdx)([?#].*)?$/i.test(parsed.dest)) return false;
    const surface = blockContentEl(blockEl);
    return !!surface && surface.children.length === 1 && surface.firstElementChild.tagName === 'IMG' &&
      surface.textContent.trim() === '';
  }
  // A pick for 替換 must be a picture a browser draws; the picker's list also
  // names .drawio, .xml and .vsdx, which belong to the insert flow.
  function isRasterImageFile(file) {
    const type = String((file && file.type) || '');
    if (type) return /^image\/(png|jpe?g|gif|webp)$/i.test(type);
    return /\.(png|jpe?g|gif|webp)$/i.test(String((file && file.name) || ''));
  }

  function cancelImageToolbarHide() {
    if (imgTbHideTimer !== null) { clearTimeout(imgTbHideTimer); imgTbHideTimer = null; }
  }
  function scheduleImageToolbarHide() {
    if (imgTb.hidden || imgTbAlt || imgTbKeyboard || imgTbHideTimer !== null) return;
    imgTbHideTimer = setTimeout(() => { imgTbHideTimer = null; if (!imgTbAlt) hideImageToolbar(); }, IMGTB_HIDE_MS);
  }
  // `opts.keepDraft` (A2): the field went away because its image left the
  // viewport, so the text typed in it is kept for the next 替代文字 on the
  // same source. Every other way out discards it.
  function hideImageToolbar(opts) {
    cancelImageToolbarHide();
    const wasAlt = imgTbAlt;
    const wasKeyboard = imgTbKeyboard;
    const hadFocus = imgTb.contains(document.activeElement);
    if (wasAlt && opts && opts.keepDraft && imgTbInput.value !== wasAlt.original) {
      const rec = imgTbBlock && imgTbBlock.isConnected ? blockRecOf(imgTbBlock) : null;
      imgTbAltDraft = rec ? { source: blockSourceOf(rec), value: imgTbInput.value, field: wasAlt.field } : null;
    } else if (wasAlt) imgTbAltDraft = null;
    imgTbAlt = null;
    imgTbBlock = null;
    imgTbKeyboard = false;
    imgTbButtonsEl.forEach((b) => { b.tabIndex = -1; });
    if (wasAlt) {
      imgTbInput.hidden = true;
      imgTbButtons.hidden = false;
      if (document.activeElement === imgTbInput) imgTbInput.blur();
      setDirty();
    }
    if (imgTb.hidden) return;
    imgTb.hidden = true;
    // Opened by keyboard: focus goes back to the block selection it came from.
    if (wasKeyboard && hadFocus && pageState.blockSelection) applySelectionClasses();
  }
  function reconcileImageToolbar() {
    if (imgTbBlock !== null && !imgTbBlock.isConnected) hideImageToolbar();
  }
  function placeImageToolbar(blockEl) {
    const img = blockEl.querySelector('img');
    const r = img ? img.getBoundingClientRect() : null;
    if (!r || (r.width === 0 && r.height === 0)) { hideImageToolbar({ keepDraft: true }); return false; }
    imgTb.hidden = false;
    const top = Math.max(r.top + IMGTB_INSET_PX, toolbarTopInset() + 4);
    if (top > r.bottom - 4) { hideImageToolbar({ keepDraft: true }); return false; }
    imgTb.style.top = Math.round(top) + 'px';
    imgTb.style.left = Math.round(Math.max(4, Math.min(r.left + IMGTB_INSET_PX,
      document.documentElement.clientWidth - imgTb.offsetWidth - 4))) + 'px';
    return true;
  }
  function showImageToolbarFor(blockEl) {
    if (waveEditorIsModal() || !blockEl || !blockEl.isConnected || !isImageBlock(blockEl)) { hideImageToolbar(); return; }
    if (pageState.gutterMenuBlockEl !== null) return; // v3.38.2: an open ⠿ menu stays on top (toggleGutterMenu())
    cancelImageToolbarHide();
    if (imgTbAlt && imgTbBlock !== blockEl) return; // the input owns the toolbar
    if (imgTbBlock === blockEl && !imgTb.hidden) return;
    imgTbBlock = blockEl;
    placeImageToolbar(blockEl);
  }

  // The one path that writes an image edit: the block found again after
  // everything that could have moved it (R104: by source, and only when it is
  // the one such block), one commitRangeEdit over its line, nothing written
  // when the source reads the same. false: refused or the render failed.
  //
  // `trace` (A4), when given, learns whether the file now refers to the new
  // destination: `referenced` is false after a refusal or a failed render
  // (rolled back), true when it landed, was superseded by a newer render
  // (the commit stands), or changed nothing.
  async function applyImageEdit(blockEl, identity, patch, trace) {
    const note = (v) => { if (trace) trace.referenced = v; };
    if (!identity || !inlineMd) { note(false); return false; }
    await settleCommits();
    const ok = await switchAwayFrom();
    if (!ok) { note(false); return false; }
    let el = blockEl && blockEl.isConnected ? blockEl : null;
    let rec = el ? blockRecOf(el) : null;
    if (!rec || blockSourceOf(rec) !== identity.source || identity.reconcileEpoch !== renderState.reconcileEpoch) {
      el = blockElByIdentity(identity);
      rec = el ? blockRecOf(el) : null;
    }
    if (!el || !rec || renderState.blocksCommits) { note(false); showError(DROPPED_GESTURE_MESSAGE, null, null); return false; }
    const source = blockSourceOf(rec);
    const next = inlineMd.rewriteImage(source, patch);
    if (next === source) { note(true); return true; }
    const r = await commitFencedRangeAndRender(rec.startLine, rec.endLine, next);
    note(r !== false && r !== null);
    return r === true;
  }
  // A4: a file this page uploaded and the file then did not take. The server
  // deletes only what its own POST /api/asset wrote; any failure is ignored,
  // the orphan is what it was before this call.
  function discardUploadedAsset(assetPath) {
    try {
      fetch('/api/asset?fileId=' + encodeURIComponent(String(ED.fileId)) + '&path=' + encodeURIComponent(assetPath),
        { method: 'DELETE', headers: { 'content-type': 'application/json' } }).catch(() => {});
    } catch (e) { /* ignored */ }
  }

  // 替換 (and T8's drop): the picked file replaces the picture, keeping alt
  // and title. A file that is not a raster picture writes nothing (R39).
  //
  // `identity` (final review I1): 替換 passes the block as captured at the
  // click, from a node on screen then (pickReplacementImage()). The node held
  // across the file dialog may since have been replaced by a render, and the
  // data-block-id it still carries then names whatever block holds that id
  // NOW: measured before this, a paragraph committed above two pictures while
  // the dialog was open, and the pick replaced the picture ABOVE the one
  // pointed at, with no notice (or, on a block that is not a picture, was
  // ignored, its upload left behind). So the block is found again with
  // refindBlock(), the one rule the rest of the editor uses, and a block that
  // cannot be found is refused with the retry notice before anything is
  // uploaded. A drop passes no identity: its node is on screen at the drop.
  async function replaceImageIn(blockEl, file, identity) {
    if (!blockEl || !file) return false;
    if (!isRasterImageFile(file)) { showNotice(IMGTB_NOT_RASTER_MESSAGE); return false; }
    let el = null;
    if (identity) {
      await settleCommits();
      el = refindBlock(blockEl, identity);
    } else {
      el = await settledGestureBlock(blockEl);
      if (!el) return false; // refused, and said so, by settledGestureBlock()
    }
    const live = el && el.isConnected && isImageBlock(el) ? captureBlockIdentity(el) : null;
    if (!live) { showError(DROPPED_GESTURE_MESSAGE, null, null); return false; }
    const path = await uploadImageBlob(file);
    if (!path) return false;
    // A4: the paragraph can change while the upload is out; the edit is then
    // refused, and the file it uploaded must not stay behind in assets/.
    const trace = { referenced: undefined };
    let applied = false;
    try {
      applied = await applyImageEdit(el, live, { dest: markdownImageDest(path) }, trace);
    } finally {
      if (!applied && trace.referenced === false) discardUploadedAsset(path);
    }
    return applied;
  }

  // `refocus`: focus goes back to the button that opened the field. Only Esc
  // asks for it, and a blur whose focus stays inside the toolbar. Final review
  // I2: a blur to anything else (a click into the text) is where the user is
  // going, and chrome never steals an edit — measured before, the click left
  // focus on 替代文字 and the next keys never reached the text.
  function exitImageAltMode(refocus) {
    if (!imgTbAlt) return;
    const field = imgTbAlt.field;
    imgTbAlt = null;
    imgTbAltDraft = null;
    imgTbButtons.hidden = false;
    // By keyboard, focus goes to the button that opened the field (moved
    // before the field is hidden, so the toolbar never sees focus leave).
    if (imgTbKeyboard && refocus === true) {
      (field === 'title' ? imgTbTitleButton : imgTbAltButton).focus({ preventScroll: true });
    }
    imgTbInput.hidden = true;
    if (document.activeElement === imgTbInput) imgTbInput.blur();
    if (imgTbBlock) placeImageToolbar(imgTbBlock);
    scheduleImageToolbarHide();
    setDirty();
  }
  // v3.27.0 (10A): `field` 'alt' (替代文字) or 'title' (圖說, the figure's
  // caption): the same field, writing the alt or the title.
  function openImageAltMode(field) { return typeAhead(() => openAltMode(field)); }
  async function openAltMode(field) {
    const which = field === 'title' ? 'title' : 'alt';
    const first = imgTbBlock;
    if (!first || imgTbAlt) return;
    cancelImageToolbarHide();
    const el = await settledGestureBlock(first);
    if (!el) { hideImageToolbar(); return; }
    const identity = captureBlockIdentity(el);
    const ok = await switchAwayFrom();
    if (!ok) { hideImageToolbar(); return; }
    const live = el.isConnected ? el : blockElByIdentity(identity);
    if (!live || !isImageBlock(live)) { hideImageToolbar(); showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    const parsed = inlineMd.parseImageParagraph(blockSourceOf(blockRecOf(live)));
    if (which === 'title' && live.hasAttribute('data-image') && !live.hasAttribute('data-figure')) {
      hideImageToolbar();
      await captionPictureBelow(live);
      return;
    }
    imgTbBlock = live;
    const original = which === 'title' ? parsed.caption : parsed.alt;
    imgTbAlt = { identity: captureBlockIdentity(live), original, field: which };
    const draft = imgTbAltDraft && imgTbAltDraft.source === blockSourceOf(blockRecOf(live)) &&
      imgTbAltDraft.field === which ? imgTbAltDraft : null;
    imgTbAltDraft = null;
    imgTbButtons.hidden = true;
    imgTbInput.hidden = false;
    const label = which === 'title' ? '圖說' : '替代文字';
    imgTbInput.placeholder = label;
    imgTbInput.setAttribute('aria-label', label);
    imgTbInput.value = draft ? draft.value : original;
    if (!placeImageToolbar(live)) return;
    imgTbInput.focus({ preventScroll: true });
    if (draft) imgTbInput.setSelectionRange(draft.value.length, draft.value.length);
    else imgTbInput.select();
    setDirty();
  }
  imgTbInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      // A5: an Esc that belongs to an IME composition cancels the composition,
      // not the field (the Enter branch below has the same guard). It stays
      // off the document handlers, whose Esc rungs would act on it.
      if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
      e.preventDefault(); e.stopPropagation(); exitImageAltMode(true); return;
    }
    // R11: leaving the keyboard-opened field by Tab / Shift+Tab commits it
    // like Enter and returns focus to the image's block selection (the
    // commit re-renders the block, so no button is left to walk on to). The
    // mouse-opened field keeps the browser's own Tab.
    const byTab = e.key === 'Tab' && imgTbKeyboard && !e.isComposing && e.keyCode !== 229;
    if ((e.key !== 'Enter' && !byTab) || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    const alt = imgTbAlt;
    const blk = imgTbBlock;
    const value = imgTbInput.value;
    const keptSel = byTab && pageState.blockSelection ? { anchorLine: pageState.blockSelection.anchorLine, focusLine: pageState.blockSelection.focusLine } : null;
    hideImageToolbar();
    if (!alt || value === alt.original) return;
    applyImageEdit(blk, alt.identity, alt.field === 'title' ? { title: value } : { alt: value })
      .then(() => { if (keptSel) setBlockSelection(keptSel); })
      .catch(showUnexpectedFailure);
  });
  imgTbInput.addEventListener('blur', (e) => {
    if (!imgTbAlt) return;
    const to = e.relatedTarget;
    exitImageAltMode(!!(to && to.nodeType === 1 && to.closest('.ed-imgtb')));
  });
  imgTbInput.addEventListener('input', () => { setDirty(); });

  // Final review I1: the 🖼 path's order (pickAndInsertImage()). The press
  // resolves any open session first and takes the block's identity while its
  // node is on screen; the dialog's callback finds the block again by that
  // identity (replaceImageIn()), never by the node it held across the dialog.
  async function pickReplacementImage(blk) {
    const el = await settledGestureBlock(blk);
    if (!el) return;
    const identity = captureBlockIdentity(el);
    const selfSession = ownsOpenSession(el);
    if (!(await switchAwayFrom())) return;
    const live = refindBlock(el, identity, selfSession);
    if (!live || !isImageBlock(live)) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    const dialogIdentity = captureBlockIdentity(live);
    openImagePicker(async (files) => { await replaceImageIn(live, files[0], dialogIdentity); }, { multiple: false });
  }
  addImgTbButton('替換', '', () => {
    const blk = imgTbBlock;
    hideImageToolbar();
    if (!blk || !blk.isConnected) return;
    pickReplacementImage(blk).catch(showUnexpectedFailure);
  });
  const imgTbAltButton = addImgTbButton('替代文字', '', () => { openImageAltMode('alt').catch(showUnexpectedFailure); });
  // v3.27.0 (10A): 圖說 — the image's title, drawn as its caption, or since
  // v3.44.0 the 「圖 N：」 paragraph below a picture that has no title.
  const imgTbTitleButton = addImgTbButton('圖說', '', () => { openImageAltMode('title').catch(showUnexpectedFailure); });
  addImgTbButton('刪除', 'ed-imgtb-delete', () => {
    const blk = imgTbBlock;
    hideImageToolbar();
    if (!blk || !blk.isConnected) return;
    clearBlockSelection();
    structureGesture(() => deleteBlockViaGutter(blk));
  });

  const imgTbButtonsEl = [].slice.call(imgTbButtons.children);

  // A1: the keyboard way in. Enter on one selected image block shows the
  // toolbar and puts focus on 替換; Tab / Shift+Tab and the left / right
  // arrows walk the three buttons (round the ends), Enter or Space presses
  // one, Esc goes back to the block selection. The block stays selected the
  // whole time. false: nothing was shown (the caller keeps its old Enter).
  function openImageToolbarByKeyboard(blockEl) {
    if (waveEditorIsModal() || !blockEl || !blockEl.isConnected || !isImageBlock(blockEl)) return false;
    cancelImageToolbarHide();
    if (imgTbAlt) exitImageAltMode();
    try { blockEl.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignored */ }
    imgTbBlock = blockEl;
    imgTbButtons.hidden = false;
    imgTbInput.hidden = true;
    if (!placeImageToolbar(blockEl)) return false;
    imgTbKeyboard = true;
    imgTbButtonsEl.forEach((b) => { b.tabIndex = 0; });
    imgTbButtonsEl[0].focus({ preventScroll: true });
    return true;
  }
  imgTb.addEventListener('keydown', (e) => {
    if (e.target === imgTbInput || !imgTbKeyboard) return;
    if (e.ctrlKey || e.metaKey) return; // Ctrl+S and the like stay the document's
    // Nothing else may reach the document handlers: with a block selected
    // they would read Enter as "open the source" and Tab as "next block".
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); hideImageToolbar(); return; }
    const at = imgTbButtonsEl.indexOf(document.activeElement);
    const step = e.key === 'ArrowRight' || (e.key === 'Tab' && !e.shiftKey) ? 1
      : e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey) ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const n = imgTbButtonsEl.length;
    imgTbButtonsEl[((at < 0 ? 0 : at) + step + n) % n].focus({ preventScroll: true });
  });
  // Focus leaving the toolbar for good (a click elsewhere) ends the keyboard
  // mode. Decided after the event: moving focus between the buttons, or into
  // the alt field, passes through a moment with none.
  imgTb.addEventListener('focusout', () => {
    if (!imgTbKeyboard) return;
    setTimeout(() => {
      if (imgTbKeyboard && !imgTbAlt && !imgTb.hidden && !imgTb.contains(document.activeElement)) hideImageToolbar();
    }, 0);
  });

  // Presses keep focus where it is; the alt input is the one thing that takes it.
  imgTb.addEventListener('mousedown', (e) => { if (e.target !== imgTbInput) e.preventDefault(); });
  document.addEventListener('mouseover', (ev) => {
    const t = ev.target;
    if (!t || typeof t.closest !== 'function' || imgTbAlt || imgTbKeyboard) return;
    if (t.closest('.ed-imgtb')) { cancelImageToolbarHide(); return; }
    // v3.40.0: the caption placeholder under a picture is in its block but is
    // not the picture: the toolbar stays off it (and off the caption typed there).
    if (t.closest('.ed-cap-slot')) { scheduleImageToolbarHide(); return; }
    const blk = t.closest('.ed-block[data-block-type="paragraph"]');
    if (blk && isImageBlock(blk)) showImageToolbarFor(blk); else scheduleImageToolbarHide();
  }, true);
  document.documentElement.addEventListener('mouseleave', () => { scheduleImageToolbarHide(); });
  // A press on a picture in a table cell opens the lightbox and also puts the
  // caret in the cell behind it, where typing could not be seen.
  document.addEventListener('click', (ev) => {
    const cell = ev.target.nodeName === 'IMG' && ev.target.closest('.ed-wys-cell');
    if (cell && document.body.hasAttribute('data-lightbox-open') && cell.contains(document.activeElement)) document.activeElement.blur();
  });
  // A2: while the alt field is open (or the toolbar was opened by keyboard) a
  // scroll or resize moves the toolbar with its image instead of closing it;
  // it goes only when the image has left the viewport, and the typed text is
  // kept for the next 替代文字 on the same source. A hover toolbar still closes
  // at once.
  function repositionOrHideImageToolbar() {
    if (!(imgTbAlt || imgTbKeyboard)) { hideImageToolbar(); return; }
    const img = imgTbBlock && imgTbBlock.isConnected ? imgTbBlock.querySelector('img') : null;
    const r = img ? img.getBoundingClientRect() : null;
    if (r && r.bottom > 0 && r.top < document.documentElement.clientHeight) placeImageToolbar(imgTbBlock);
    else hideImageToolbar({ keepDraft: true });
  }
  document.addEventListener('scroll', (ev) => {
    if (ev.target === imgTbInput || imgTb.contains(ev.target)) return;
    repositionOrHideImageToolbar();
  }, { passive: true, capture: true });
  window.addEventListener('resize', () => { repositionOrHideImageToolbar(); });

  return {
    IMGTB_INSET_PX, IMGTB_HIDE_MS, imgTb, imgTbInput, isImageBlock, isRasterImageFile, hideImageToolbar,
    reconcileImageToolbar, applyImageEdit, replaceImageIn, openImageToolbarByKeyboard,
    get imgTbBlock() { return imgTbBlock; },
    get imgTbAlt() { return imgTbAlt; },
    get imgTbAltDraft() { return imgTbAltDraft; },
  };
}

return { create };

});
