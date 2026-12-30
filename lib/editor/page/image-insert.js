'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageImageInsert` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageImageInsert = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// A picture, a draw.io or a Visio file put into the page: uploaded, then written as an
// image paragraph where the gesture was. The toolbar's and the "/" menu's file dialog,
// a new draw.io diagram, and files dropped from outside.
//
// State read: nothing.
// State written: nothing.
// Gives: pickImageIntoParagraph, uploadImageBlob, markdownImageDest, insertImages, pickAndInsertImage,
//   drawioStarterPicker, visioPicker, openImagePicker, imageViaToolbar, dragCarriesFiles, wireImageDrop,
//   insertableFile.
function create(page) {
  const {
    ED, switchAwayFrom, showError, showNotice, describeFailure, showUnexpectedFailure,
    describeHttpFailure, blockContentEl, isListParaEl, insertBlockBelow, isTransient, isBlankRow,
    transientAnchorEl, slashSurfaceText, replaceParagraphWithLines, commitPastedLinesAtTransient,
    ownsOpenSession, captureBlockIdentity, DROPPED_GESTURE_MESSAGE, settledGestureBlock, refindBlock,
    focusBlockAtLine, aimToolbarAtFocus, refuseListParaInsert, captureCaretForSave,
    restoreCaretForSave, assetLib, liveToolbarBlock, viewMode, insertFilesInMdPane, lastBlockEl,
    pasteHold, landAfterPaste, waveEditorIsModal, isImageBlock, isRasterImageFile, replaceImageIn,
  } = page;

  // ── 追加 3: images ─────────────────────────────────────────────────────
  const TOOLBAR_UNSUPPORTED_IMAGE_MESSAGE =
    '只接受 PNG / JPEG / GIF / WebP 圖片、draw.io 的 .drawio / .xml，或 Visio 的 .vsdx';
  // The one place the three accepted diagram extensions are written down on
  // this side. /api/asset owns the same list plus the content check.
  const DRAWIO_NAME_RE = /\.(drawio|xml|vsdx)$/i;

  /**
   * Is this File something the insert path will even try to send?
   *
   * ONE predicate with three call sites -- the `drop` filter,
   * `clipboardItemsOf()` and `uploadImageBlob()` -- because three copies of
   * "is this insertable" is three chances to disagree. v3.4.1's first cut
   * widened only two of them and the `drop` filter kept dropping .drawio
   * files on the floor: the filter runs BEFORE insertImages(), so the file
   * never entered the pipeline and there was no banner, no request, no
   * failure -- nothing at all happened, which is indistinguishable from the
   * feature not existing.
   *
   * "Will try to send" is the whole claim. Whether anything is WRITTEN is
   * decided by /api/asset, which re-checks the extension against its own two
   * literals and then parses the bytes.
   */
  function insertableFile(f) {
    if (!f || !assetLib) return false;
    return !!(assetLib.extFor(f.type) || DRAWIO_NAME_RE.test(f.name || ''));
  }
  const TOOLBAR_NO_ANCHOR_MESSAGE = '找不到可以插入圖片的位置';

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onerror = () => reject(new Error('could not read the image'));
      fr.onload = () => {
        // readAsDataURL gives 'data:<mime>;base64,<payload>' — the endpoint
        // wants the payload alone, and derives the extension from the mime
        // it is told, never from this prefix.
        const s = String(fr.result || '');
        const comma = s.indexOf(',');
        resolve(comma === -1 ? '' : s.slice(comma + 1));
      };
      fr.readAsDataURL(blob);
    });
  }

  // Uploads one blob and answers its 'assets/<name>' path, or null (a banner
  // is already showing by then). The MIME whitelist is asked BEFORE the round
  // trip so an unsupported drop is refused instantly and locally — the server
  // asks the same question again, and it is the server's answer that is
  // authoritative.
  async function uploadImageBlob(blob) {
    if (!blob) return null;
    // A .drawio arrives with `type === ''` -- browsers have no media type for
    // it -- so `extFor()` alone answered "unsupported" without ever asking the
    // server. The name is enough to get the request SENT; it is not enough to
    // get anything written: /api/asset re-checks the extension against its own
    // two literals and then parses the bytes. Keep the two rules the same
    // shape, and let the server's refusal be the one the user sees.
    if (!insertableFile(blob)) {
      showNotice(TOOLBAR_UNSUPPORTED_IMAGE_MESSAGE);
      return null;
    }
    let data;
    try {
      data = await blobToBase64(blob);
    } catch (e) {
      showError('圖片讀取失敗 — ' + describeFailure(e), null, null);
      return null;
    }
    let res;
    try {
      res = await fetch('/api/asset', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          fileId: ED.fileId, mime: blob.type, name: blob.name || 'image', data: data,
          fresh: blob.md2docFresh === true,
        }),
      });
    } catch (e) {
      showError('圖片上傳失敗 — ' + describeFailure(e) + '。檔案未寫入。', null, null);
      return null;
    }
    if (!res.ok) {
      const reason = await describeHttpFailure(res);
      showError('圖片上傳失敗 — ' + reason + '。檔案未寫入。', null, null);
      return null;
    }
    let j;
    try { j = await res.json(); } catch (e) { j = null; }
    // A refusal carries a reason; saying "伺服器回應格式不正確" instead is a
    // second wrong answer on top of the first. The content gate added in
    // v3.4.1 makes this reachable for an ordinary mistake -- picking an .xml
    // that is not a draw.io diagram -- so the reason has to arrive.
    if (!res.ok) {
      const why = (j && typeof j.error === 'string' && j.error) ? j.error : ('HTTP ' + res.status);
      showError('檔案上傳失敗 — ' + why, null, null);
      return null;
    }
    if (!j || typeof j.path !== 'string') {
      showError('圖片上傳失敗 — 伺服器回應格式不正確。', null, null);
      return null;
    }
    return j.path;
  }

  // asset.js's sanitizeName() deliberately keeps spaces (and everything else
  // that is not a path separator or a drive colon) — a screenshot really is
  // called 'Screen Shot 2026-09-03 at 14.02.11.png'. A bare space, or a
  // parenthesis, inside an inline image destination ends the destination
  // early, so `![](assets/My Shot.png)` renders as literal text. Percent-
  // encoding exactly those characters fixes it in both directions: browsers
  // resolve the escape, and md2doc's own resolveAssetPath() decodes the
  // filePart before probing the disk (it also probes the raw form, so
  // non-ASCII characters are deliberately left alone rather than escaped).
  // '%' itself is encoded FIRST by being in the same character class, so a
  // filename that already contains one cannot be double-decoded.
  // '#' would start a page name (`a.drawio#Page-2`); a folder may be `C#`.
  const TOOLBAR_MD_DEST_UNSAFE_RE = /[%\s()<>"'#]/g;
  function markdownImageDest(p) {
    return String(p == null ? '' : p).replace(TOOLBAR_MD_DEST_UNSAFE_RE, (c) => {
      const hex = c.charCodeAt(0).toString(16).toUpperCase();
      return '%' + (hex.length < 2 ? '0' + hex : hex);
    });
  }

  // Uploads every image in `blobs` and lands them as ONE block insertion (one
  // drop is one undo step), a paragraph each.
  // `caret`: pasteHold(): typing goes on after it.
  async function insertImages(blobs, anchorEl, caret) {
    // An empty line left during the upload is redrawn: the block above it.
    const near = anchorEl && isTransient(anchorEl) ? transientAnchorEl(anchorEl) : anchorEl;
    const print = captureBlockIdentity(near);
    const paths = [];
    for (let i = 0; i < blobs.length; i += 1) {
      const p = await uploadImageBlob(blobs[i]);
      if (p) paths.push(p);
    }
    if (!paths.length) return;
    const target = anchorEl && anchorEl.isConnected ? anchorEl : (print && refindBlock(near, print)) || lastBlockEl();
    if (!target) { showNotice(TOOLBAR_NO_ANCHOR_MESSAGE); return; }
    // v3.18.0 T4 (PR-8): an image block cannot go into a continuation paragraph.
    if (isListParaEl(target)) { refuseListParaInsert(); return; }
    const newLines = [];
    paths.forEach((p, i) => {
      if (i > 0) newLines.push('');
      newLines.push('![](' + markdownImageDest(p) + ')');
    });
    // v3.14.0 T4: a transient has no source line to insert below; the images
    // replace it (after its own text, if it has any), as one op.
    if (isTransient(target) || isBlankRow(target)) {
      await commitPastedLinesAtTransient(target, newLines, caret);
      return;
    }
    await insertBlockBelow(target, 'paragraph', { lines: newLines, caret });
  }

  // v3.2.1: 「插入圖片竟然無法在我當前的位置後插入，每次都跑到最後」. Two
  // separate mechanisms put the image at EOF, and BOTH were measured — the
  // second one is the reason this function is longer than it looks like it
  // needs to be.
  //
  //   (a) `input.click()` below is a SYNTHETIC click. It bubbles to the
  //       document delegator, which reads it as a click landing outside every
  //       block → switchAwayFrom() → commit + re-render → the anchor node
  //       captured a moment earlier is detached → insertImages() falls back to
  //       lastBlockEl() and the image lands at the end of the file.
  //       Deterministic whenever the block the user is in is dirty, which is
  //       exactly the reported gesture.
  //
  //   (b) stopPropagation() on that click is NECESSARY BUT NOT SUFFICIENT. It
  //       fixes the reported gesture, yet the anchor stayed a raw DOM node
  //       held across the file dialog: a FULL render landing between the click
  //       and the `change` event detaches it and the image is back at EOF.
  //       The v3.2.0 patch path is not the exposure — two forced mid-dialog
  //       renders (a commit in another block, a ⠿ 刪除 of another block) were
  //       measured to patch and leave the anchor attached — but a full render
  //       is one patchmap() miss away (it returns null whenever there is no
  //       usable editRange), and a real OS file dialog stays open for as long
  //       as the user takes. So the window is small, not hypothetical.
  //
  // Hence both halves: stop the synthetic click from reading as an
  // outside-click, AND resolve the open session BEFORE the picker opens while
  // carrying the anchor as a stable IDENTITY that is re-resolved when the
  // files come back, instead of as a node reference. The identity triple is
  // insertBlockBelow()'s (captureBlockIdentity / ownsOpenSession /
  // refindBlock + reresolveBlockElAfterSelfCommit) — that function solved
  // this same problem for its own anchor and the image path simply never
  // adopted it. Do not "simplify" the re-resolution away: it is the half that
  // survives the dialog.
  //
  // ⚠ ORDERING: `await switchAwayFrom()` runs BEFORE input.click(). Chrome
  // gates the file picker on TRANSIENT user activation, which is time-based
  // (~5 s) and is NOT spent by awaiting a promise, so the picker still opens.
  // The journey scenario presses 🖼 on a DIRTY block, so a real commit — an
  // /api/render round trip — runs inside that await; if the activation were
  // spent, waitForFileChooser() there would time out. A commit slower than
  // the activation window would be the one way this ordering could bite.
  // v3.15.0 T1: `anchorBlock` — the "/" menu's 圖片 names the paragraph it
  // was typed in; the toolbar passes nothing and keeps its own anchor.
  // v3.27.0 (7): `pick` stands in for the file dialog (draw.io 圖's starter).
  async function pickAndInsertImage(anchorBlock, pick) {
    // Captured BEFORE switchAwayFrom(), because that is what can renumber the
    // ids and rewrite the source — see captureBlockIdentity()'s comment.
    // R94: a toolbar insert anchored on a block waits for a commit in flight.
    const blockEl = await settledGestureBlock(anchorBlock || liveToolbarBlock() || lastBlockEl());
    if (!blockEl) return;
    const identity = captureBlockIdentity(blockEl);
    // The commit inside switchAwayFrom() can be a rewrite of THIS block's own
    // source, in which case refindBlock()'s fingerprint is guaranteed to
    // miss because WE are the reason the source changed; the narrowed
    // re-resolve is used only then. Same reasoning as insertBlockBelow().
    const selfSession = ownsOpenSession(blockEl);
    if (!(await switchAwayFrom())) return;
    const anchorEl = refindBlock(blockEl, identity, selfSession);
    // Fix round 1 (I1, R35): the retry notice, as every re-find refusal.
    if (!anchorEl) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
    // Re-captured AFTER the commit: `identity` above holds the PRE-commit
    // fingerprint, which the commit we just awaited may itself have
    // invalidated. What has to survive the dialog is the anchor as it stands
    // now.
    const dialogIdentity = captureBlockIdentity(anchorEl);
    (pick || openImagePicker)((files) => {
      // (b) above. A render that landed while the dialog was open detached
      // `anchorEl`; the identity still names the block the user pointed at.
      // If even that misses, the block the user aimed at no longer exists as
      // it was — refuse (and skip the upload, so no orphan lands in the
      // user's assets/) rather than silently appending at EOF, which is the
      // very symptom being fixed.
      const live = refindBlock(anchorEl, dialogIdentity);
      if (!live) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
      insertImages(files, live, pasteHold());
    });
  }

  // v3.27.0 (7): 「draw.io 圖」 writes a new diagram rather than asking for
  // one: assets/diagram.drawio (diagram-2.drawio, … when taken; /api/asset
  // names it) holding one rounded box, and the page shows it as an image the
  // way any .drawio reference is drawn. Opened in draw.io and saved there, it
  // is drawn again (the staleness heartbeat).
  const DRAWIO_STARTER = '<mxfile host="md2doc"><diagram id="md2doc-starter" name="Page-1">' +
    '<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" page="0"><root><mxCell id="0"/>' +
    '<mxCell id="1" parent="0"/><mxCell id="2" value="draw.io 圖" style="rounded=1;whiteSpace=wrap;html=1;" ' +
    'vertex="1" parent="1"><mxGeometry x="0" y="0" width="160" height="60" as="geometry"/></mxCell>' +
    '</root></mxGraphModel></diagram></mxfile>\n';
  function drawioStarterPicker(onFiles) {
    const file = new File([DRAWIO_STARTER], 'diagram.drawio', { type: '' });
    // Always a file of its own: two untouched starters hold the same bytes, and
    // the server would otherwise answer with the older one (find-asset.js).
    file.md2docFresh = true;
    Promise.resolve().then(() => onFiles([file]));
  }

  // The hidden file input both image paths open; `onFiles` gets the picked
  // files (never called for an empty pick). v3.15.0 B1 fix: shared with
  // pickImageIntoParagraph().
  // `onCancel` (v3.17.3 A6): the dialog was dismissed, which the browser says
  // with a `cancel` event on the input; the input goes either way.
  function visioPicker(onFiles, opts) {
    openImagePicker(onFiles, Object.assign({ accept: '.vsdx' }, opts));
  }

  function openImagePicker(onFiles, { multiple = true, onCancel, accept } = {}) {
    const input = document.createElement('input');
    input.type = 'file';
    // v3.4.1: extension tokens sit beside the MIME tokens deliberately.
    // `.drawio` has no registered media type, so a MIME-only accept list
    // cannot name it and the dialog greys the file out -- which is how
    // v3.4.0 shipped a renderer that embeds .drawio/.xml next to an insert
    // button that could not pick one. Mixing the two token kinds is what
    // the attribute is specified for.
    input.accept = 'image/png,image/jpeg,image/gif,image/webp,.drawio,.xml,.vsdx';
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.hidden = true;
    // (a) in pickAndInsertImage()'s comment.
    input.addEventListener('click', (e) => e.stopPropagation());
    document.body.appendChild(input);
    input.addEventListener('change', () => {
      const files = input.files ? Array.prototype.slice.call(input.files) : [];
      input.remove();
      if (!files.length) return;
      Promise.resolve(onFiles(files)).catch(showUnexpectedFailure);
    });
    input.addEventListener('cancel', () => {
      input.remove();
      if (typeof onCancel === 'function') Promise.resolve(onCancel()).catch(showUnexpectedFailure);
    });
    input.click();
  }

  // backlog #6 — see undoViaToolbar()/redoViaToolbar()'s shared comment.
  // pickAndInsertImage() resolves (its own switchAwayFrom() included) well
  // before the user has picked a file — the `input.click()` above only OPENS
  // the native file dialog, it does not await a selection — so capturing
  // before and restoring right after this call lands at exactly the same
  // point in the gesture saveViaToolbar()'s pair does for `save`: after the
  // commit-and-render that can strand the caret, before the (much later,
  // asynchronous, maybe-never-arrives) file selection that focuses somewhere
  // new anyway.
  async function imageViaToolbar() {
    const saved = captureCaretForSave();
    await pickAndInsertImage();
    restoreCaretForSave(saved);
    aimToolbarAtFocus(); // v3.18.2 K27
  }

  function dragCarriesFiles(e) {
    const dt = e.dataTransfer;
    if (!dt || !dt.types) return false;
    return Array.prototype.indexOf.call(dt.types, 'Files') !== -1;
  }

  function wireImageDrop() {
    document.addEventListener('dragover', (e) => {
      // Nothing is dropped into a document behind a modal. Returning WITHOUT
      // preventDefault() is what makes the browser refuse the drop, so the
      // gesture is declined visibly rather than swallowed.
      if (waveEditorIsModal()) return;
      if (!dragCarriesFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });
    document.addEventListener('drop', (e) => {
      // MEASURED before this line existed: a PNG dropped on the open wave panel
      // took the document behind it from 4 blocks to 5 and put an `<img>` into
      // `.content`, with the overlay still up and saying nothing.
      if (waveEditorIsModal()) return;
      if (!dragCarriesFiles(e)) return;
      const files = e.dataTransfer
        ? Array.prototype.slice.call(e.dataTransfer.files || [])
        : [];
      const images = files.filter(insertableFile);
      if (!images.length) return; // not ours: let the page do whatever it would
      e.preventDefault();
      if (viewMode() !== 'page') { insertFilesInMdPane(images); return; }
      const anchorEl = (e.target && e.target.closest) ? e.target.closest('.ed-block') : null;
      // D18 (v3.17.0): a raster picture dropped ON a picture replaces it (the
      // first file only, one op). A .drawio drop keeps inserting.
      if (anchorEl && isImageBlock(anchorEl) && isRasterImageFile(images[0])) {
        // v3.17.0 T9a (R61): a throw (an upload that rejects) is reported,
        // never left as an unhandled rejection.
        replaceImageIn(anchorEl, images[0]).catch(showUnexpectedFailure);
        return;
      }
      insertImages(images, anchorEl || liveToolbarBlock() || lastBlockEl(), pasteHold());
    });
  }

  // B1 fix (I2): 圖片 chosen in a real paragraph that holds nothing but the
  // "/query". The picker opens with the paragraph untouched (no commit first:
  // the picked image replaces it, as one op, and a picker left unanswered
  // changes nothing). When the files come back the paragraph is found again
  // — a render meanwhile may have rebuilt it — and replaced if it still holds
  // just the "/query"; if it was edited, the image goes below it instead.
  // v3.27.0 (7): `pick` stands in for the file dialog (draw.io 圖's starter).
  function pickImageIntoParagraph(blockEl, pick) {
    const surface = blockContentEl(blockEl);
    const typed = surface ? slashSurfaceText(surface) : '';
    const identity = captureBlockIdentity(blockEl);
    // Fix round 1 (C1): gated like every other self-commit fallback; it used
    // to be taken for any render, its own or not.
    const selfSession = ownsOpenSession(blockEl);
    (pick || openImagePicker)(async (files) => {
      let live = refindBlock(blockEl, identity, selfSession);
      // Fix round 1 (I1, R35): the retry notice, as every re-find refusal.
      if (!live) { showError(DROPPED_GESTURE_MESSAGE, null, null); return; }
      const liveSurface = blockContentEl(live);
      if (!liveSurface || slashSurfaceText(liveSurface) !== typed) { await insertImages(files, live, pasteHold()); return; }
      const hold = pasteHold();
      const paths = [];
      for (let i = 0; i < files.length; i += 1) {
        const pth = await uploadImageBlob(files[i]);
        if (pth) paths.push(pth);
      }
      if (!paths.length) return;
      const newLines = [];
      paths.forEach((pth, i) => {
        if (i > 0) newLines.push('');
        newLines.push('![](' + markdownImageDest(pth) + ')');
      });
      const startLine = await replaceParagraphWithLines(live, liveSurface, newLines);
      if (startLine !== null) await landAfterPaste(startLine, newLines, hold);
    }, {
      // v3.17.3 A6 (R8): a dismissed dialog consumes the "/圖片" text, by the
      // commit the picked file would have made, minus the image. A paragraph
      // that was edited meanwhile, or that cannot be found again, is left alone.
      onCancel: async () => {
        const live = refindBlock(blockEl, identity, selfSession);
        const liveSurface = live ? blockContentEl(live) : null;
        if (!liveSurface || slashSurfaceText(liveSurface) !== typed) return;
        const startLine = await replaceParagraphWithLines(live, liveSurface, []);
        if (startLine !== null) focusBlockAtLine(startLine, true);
      },
    });
  }

  return {
    pickImageIntoParagraph, uploadImageBlob, markdownImageDest, insertImages, pickAndInsertImage,
    drawioStarterPicker, visioPicker, openImagePicker, imageViaToolbar, dragCarriesFiles,
    wireImageDrop, insertableFile,
  };
}

return { create };

});
