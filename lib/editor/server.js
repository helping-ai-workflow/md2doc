'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const drawioLib = require('../drawio.js');
const vsdxLib = require('../vsdx.js');
const { renderMarkdown, buildKatexStyleTag, diagramEnginePaths, createBakeBrowser } = require('../md2doc.js');
const { createDotPreview } = require('./dot-preview.js');
const settings = require('./settings.js');
const exporter = require('./export.js');
const opener = require('./open.js');
const { EARLY_SCRIPT } = require('../theme/tokens.js');

const LINEOPS_SRC = fs.readFileSync(path.join(__dirname, 'lineops.js'), 'utf8');
// The document the page holds; reads window.md2docLineOps, so it follows LINEOPS_SRC.
const DOC_STATE_SRC = fs.readFileSync(path.join(__dirname, 'doc-state.js'), 'utf8');
// What the page knows about its own drawing; reads no other module.
const RENDER_STATE_SRC = fs.readFileSync(path.join(__dirname, 'render-state.js'), 'utf8');
const FLIGHT_STATE_SRC = fs.readFileSync(path.join(__dirname, 'flight-state.js'), 'utf8');
// v3.17.7: marked's browser build (the package's exported `marked.min.js`,
// UMD, defines the global `marked`), so inline-md.js can parse the bytes it
// is about to save and check that the reader shows the marks the editor held
// (serializeInline()). Injected before inline-md.js; inline-md.js looks the
// global up at its first serialize, so the order is for reading, not load.
const MARKED_SRC = fs.readFileSync(require.resolve('marked/marked.min.js'), 'utf8');
const INLINE_MD_SRC = fs.readFileSync(path.join(__dirname, 'inline-md.js'), 'utf8');
const KEEP_MD_SRC = fs.readFileSync(path.join(__dirname, 'keep-md.js'), 'utf8'); // read by table-md.js
const TABLE_MD_SRC = fs.readFileSync(path.join(__dirname, 'table-md.js'), 'utf8');
// Task 4 (Phase 3): list-md.js's browser factory reads `root.md2docInlineMd`
// directly (same pattern table-md.js uses) — must land after inline-md.js,
// same as table-md.js above. Order relative to table-md.js itself doesn't
// matter (list-md.js never reads window.md2docTableMd), but it's injected
// right after it to keep the two sibling serializers grouped together.
const LIST_MD_SRC = fs.readFileSync(path.join(__dirname, 'list-md.js'), 'utf8');
const HISTORY_SRC = fs.readFileSync(path.join(__dirname, 'history.js'), 'utf8');
// Task 6: spec §3.4's shift-then-clamp, a pure data transform with no
// dependency on any other editor module — order among these is irrelevant, it
// only has to land before client.js reads window.md2docIndentClamp.
const INDENT_CLAMP_SRC = fs.readFileSync(path.join(__dirname, 'indent-clamp.js'), 'utf8');
// S2 spec §3.2/§4.3: the pure marker stripper/emitter behind the 轉換成
// submenu. Same "no dependency on any other editor module" property as
// indent-clamp.js above — it only has to land before client.js reads
// window.md2docConvertMd.
const CONVERT_MD_SRC = fs.readFileSync(path.join(__dirname, 'convert-md.js'), 'utf8');
// v3.15.0 T1: the "/" block menu's catalogue (its items, filter and
// skeletons). Pure, no dependency on any other editor module; it only has to
// land before client.js reads window.md2docBlockCatalog.
const BLOCK_CATALOG_SRC = fs.readFileSync(path.join(__dirname, 'block-catalog.js'), 'utf8');
// v3.27.0 (5): find & replace's pure core; reads window.marked, so it follows MARKED_SRC.
const FIND_MD_SRC = fs.readFileSync(path.join(__dirname, 'find-md.js'), 'utf8');
// v3.42.0: the whole-document Markdown pane (window.md2docMdPane); no
// dependency on any other editor module.
const MD_PANE_SRC = fs.readFileSync(path.join(__dirname, 'md-pane.js'), 'utf8');
// v3.17.0 T1: the pure core of the in-place code editor (fence parse/build,
// language list, Enter/Tab/Shift+Tab text edits, the edit's own undo history).
// No dependency on any other editor module; lands right after block-catalog.
const CODE_EDIT_SRC = fs.readFileSync(path.join(__dirname, 'code-edit.js'), 'utf8');
// Unsaved work that survives a crash (docs/claude/drafts.md).
const draftStore = require('./draft-store.js');
// v3.29.0 (1): 文件資訊's pure core (window.md2docFrontMatterEdit), no
// dependency on any other editor module.
const FRONT_MATTER_EDIT_SRC = fs.readFileSync(path.join(__dirname, 'front-matter-edit.js'), 'utf8');
// v3.33.0: 「有新版本」's pure core (window.md2docUpdateNotice), injected only
// on a page whose server was given `updateCheck` (the Windows zip).
const UPDATE_NOTICE_SRC = fs.readFileSync(path.join(__dirname, 'update-notice.js'), 'utf8');
const updateNotice = require('./update-notice.js');
const { createInstaller, createRound, coordinate, httpPeer, httpRequest } = require('./update-install.js');
// v3.28.0: 重新編號標題's pure planner (window.md2docRenumber) and 複製此節's
// clipboard builder, shared with the reader page (window.md2docSectionCopy).
// Neither depends on another editor module.
// Figure, table and section numbers and the links that name them; reads window.marked
// and window.md2docCaptions (docs/claude/numbering.md).
const CAPTIONS_SRC = fs.readFileSync(path.join(__dirname, '..', 'captions.js'), 'utf8');
const NUMBERING_SRC = fs.readFileSync(path.join(__dirname, '..', 'numbering.js'), 'utf8');
const RENUMBER_SRC = fs.readFileSync(path.join(__dirname, 'renumber.js'), 'utf8');
const SECTION_COPY_SRC = fs.readFileSync(path.join(__dirname, '..', 'section-copy.js'), 'utf8');
// v3.2.0: the pure string-diff module behind incremental DOM patching —
// stripBlockId()/patchmap() compare oldParts[i] against newParts[j] with only
// data-block-id normalized (see the global constraint on that). Same "no
// dependency on any other editor module" property as indent-clamp.js and
// convert-md.js above; it only has to land before client.js reads
// window.md2docPatchmap.
const PATCHMAP_SRC = fs.readFileSync(path.join(__dirname, 'patchmap.js'), 'utf8');
// v3.30.0 (perf): POST /api/render's delta against a render the page holds
// (window.md2docRenderDelta on the page; see the module's header).
const renderDelta = require('./render-delta.js');
const { createMermaidMemo } = require('../mermaid-bake.js');
const RENDER_DELTA_SRC = fs.readFileSync(path.join(__dirname, 'render-delta.js'), 'utf8');
// S3 spec §3.3/§3.6/§4.4: the pure block multi-select model — line-range
// normalization, membership, Shift+arrow stepping, the §3.3 grip rule and the
// post-operation collapse. Same "no dependency on any other editor module"
// property as indent-clamp.js and convert-md.js above; it only has to land
// before client.js reads window.md2docSelection.
const SELECTION_SRC = fs.readFileSync(path.join(__dirname, 'selection.js'), 'utf8');
const BLOCK_UNITS_SRC = fs.readFileSync(path.join(__dirname, 'block-units.js'), 'utf8');
// Table cell-range selection's pure model — same "no dependency on any other
// editor module" property as selection.js; it only has to land before
// client.js reads window.md2docCellRange.
const CELL_RANGE_SRC = fs.readFileSync(path.join(__dirname, 'cell-range.js'), 'utf8');
// v3.1.0 Task E: the four Phase-1 modules behind the visible toolbar, the
// paste pipeline and the image-drop asset endpoint (the whole-document
// source escape hatch went with v3.10.0). Same "pure module, no dependency on any other editor
// module" property as indent-clamp.js / convert-md.js / selection.js above —
// each only has to land before client.js reads its window global.
const TOOLBAR_MODEL_SRC = fs.readFileSync(path.join(__dirname, 'toolbar-model.js'), 'utf8');
const ICONS_SRC = fs.readFileSync(path.join(__dirname, 'icons.js'), 'utf8');
const ASSET_SRC = fs.readFileSync(path.join(__dirname, 'asset.js'), 'utf8');
// turndown's BROWSER build. node's `require('turndown')` resolves to
// lib/turndown.cjs.js, which is not loadable as a plain <script> tag — the
// UMD build is, and it defines the global `TurndownService` that
// paste-md.js's getTurndownService() reads at CALL time (not factory time,
// so this tag's position relative to paste-md.js's is not load-bearing;
// it is injected first anyway, to keep the dependency reading left-to-right).
const TURNDOWN_SRC = fs.readFileSync(
  require.resolve('turndown/lib/turndown.browser.umd.js'), 'utf8');
const PASTE_MD_SRC = fs.readFileSync(path.join(__dirname, 'paste-md.js'), 'utf8');

// v3.4.0 batch3 Task 6: the wavedrom GUI's modules.
//
// wave-codec.js / wave-geometry.js / wave-store.js are plain CommonJS ON
// PURPOSE, and rewriting them into the UMD header every other module here uses
// is not available: test/wave-codec.test.js bans the spelling `require(` in the
// codec outright, test/wave-geometry.test.js bans every host-object read a UMD
// header performs (`typeof self`, `root.x = …`), and test/wave-store.test.js
// pins the store's require list to exactly `["require('./wave-codec.js')"]`. So
// the browser gets them through the small CommonJS shim below instead —
// the module text itself is inlined byte for byte.
//
// v3.6.0 Task 1: wave-draw.js joins them, plain CommonJS too — a pure
// extraction out of wave-ui.js, not test-guarded like the other three, but
// needing the identical shim for a different reason: wave-ui.js itself is
// injected as a bare <script> with no `require()` of its own (see its own
// header comment), so it cannot resolve `require('./wave-draw.js')` in the
// browser any more than the page around it could. `createWaveEditor()` takes
// it in as `opts.draw` instead, the same way it already takes `opts.codec`
// and `opts.geometry`.
//
// v3.6.0 Task 2: wave-panels.js joins them for the identical reason —
// another pure extraction out of wave-ui.js (the toolbar, the right-hand
// panels and the lane rail this time), needing the same shim because
// wave-ui.js still cannot `require()` anything in the browser. Taken in as
// `opts.panels`.
//
// wave-ui.js is UMD like its neighbours and needs no shim; in the page it
// defines `window.md2docWaveUi` and takes the other five as parameters.
const WAVE_OVERFLOW_SRC = fs.readFileSync(path.join(__dirname, '..', 'wave-overflow.js'), 'utf8');
const WAVE_CODEC_SRC = fs.readFileSync(path.join(__dirname, 'wave-codec.js'), 'utf8');
const WAVE_GEOMETRY_SRC = fs.readFileSync(path.join(__dirname, 'wave-geometry.js'), 'utf8');
// wave-redesign P1 Task 4: the engine-drawn canvas (createCanvas), same shim.
const WAVE_CANVAS_SRC = fs.readFileSync(path.join(__dirname, 'wave-canvas.js'), 'utf8');
const WAVE_STORE_SRC = fs.readFileSync(path.join(__dirname, 'wave-store.js'), 'utf8');
const WAVE_DRAW_SRC = fs.readFileSync(path.join(__dirname, 'wave-draw.js'), 'utf8');
const WAVE_PANELS_SRC = fs.readFileSync(path.join(__dirname, 'wave-panels.js'), 'utf8');
const WAVE_UI_SRC = fs.readFileSync(path.join(__dirname, 'wave-ui.js'), 'utf8');
// client.js's own features, one file each (docs/claude/editor-modules.md).
const { PAGE_PARTS } = require('./page/index.js');
const reviewFile = require('./review-file.js');
const { editCss } = require('../review-css.js');
const REVIEW_CSS = editCss();
const REVIEW_PLACE_SRC = fs.readFileSync(path.join(__dirname, '..', 'review-place.js'), 'utf8');
const REVIEW_UI_SRC = fs.readFileSync(path.join(__dirname, '..', 'review-ui.js'), 'utf8');

// One CommonJS module, wrapped so a plain <script> can carry it.
//
// The `'use strict'` is the FIRST statement of the script, not of the wrapper
// function, so the whole tag — module body included — is strict. That is
// load-bearing rather than tidy: the store deep-freezes every document it
// keeps, and a frozen object only BITES in strict mode. test/wave-store.test.js
// T24 measured the sloppy-mode alternative — four of five writes to a frozen
// document were silent — so a wrapper that lost the prologue would put the
// original corruption back and make it quieter.
//
// `require` here resolves by basename against what has already been shimmed,
// which is enough for the only two edges that exist (both './wave-codec.js')
// and stays a total function for anything else: an unknown name answers
// undefined and the module that asked fails where it asked.
function waveModuleTag(name, src, nonce) {
  return '<script' + nonceAttr(nonce) + '>\'use strict\';\n' +
    'window.__md2docWave = window.__md2docWave || {};\n' +
    '(function () {\n' +
    'var module = { exports: {} };\n' +
    'var exports = module.exports;\n' +
    'function require(p) { return window.__md2docWave[String(p).split(\'/\').pop()]; }\n' +
    src + '\n' +
    'window.__md2docWave[' + JSON.stringify(name) + '] = module.exports;\n' +
    '})();</script>\n';
}

// The SAME pure module the page gets, required here for the node side of
// /api/asset. asset.js is deliberately free of `require('fs')`/`require('path')`
// (it is plain string arithmetic), so every filesystem decision below is made
// here — including the '/'-normalization isWithin's contract demands.
const assetLib = require('./asset.js');
const { findSameFile } = require('./find-asset.js');
const { isWslUncPath } = require('../wsl-path.js');

// asset.js's isWithin() is POSIX-only BY CONTRACT (see its own comment): it
// does not understand '\\' as a separator and fails CLOSED on a native-Windows
// path, refusing every legitimate write. Normalizing at this boundary is the
// caller's job, and this is that boundary.
function toPosixPath(p) {
  return String(p === null || p === undefined ? '' : p).split('\\').join('/');
}

// v3.22.1 (batch 1, security): the edit page's Content-Security-Policy.
// Raw HTML in a document is part of the page (marked passes it through), and
// before this an `<img onerror>` in one document could POST /api/save with
// the page's own rights and overwrite any open file. Scripts now run only
// when they carry this response's nonce; inline event handlers and
// `javascript:` URLs never do. 'strict-dynamic' lets a nonced script load
// more (client.js's ensureDiagramEngines() appends /api/lib/*.js), so no host
// list is needed. No 'unsafe-eval': the one eval on the page was WaveDrom's
// ProcessAll, which edit mode no longer calls (see lib/md2doc.js's
// diagramInitHookScript). Styles are not restricted.
// Images (v3.31.0): exactly what the reader page can show. A local image is
// inlined as a data: URI at render time (a relative path, an absolute one, a
// file: URL), a URL image loads from its host over https: or http: as it does
// on the reader page and in the PDF (an intranet http: picture included), and
// blob: is the page's own exports. A file: URL is never loadable from an http
// page, whatever the policy says. http: also matches this server's own
// origin, so a document's <img src="/api/..."> (or a missing relative image,
// which the browser resolves against /edit/) is refused by the server
// instead: nothing md2doc draws fetches an image from it, and any request
// with Sec-Fetch-Dest: image is answered 404 before every route. The page is
// served with referrer-policy no-referrer, so a URL image's host is not told
// the editor's port.
function nonceAttr(nonce) {
  return nonce ? ' nonce="' + nonce + '"' : '';
}
function editPageCsp(nonce) {
  return "script-src 'nonce-" + nonce + "' 'strict-dynamic'; img-src data: blob: https: http:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
}
// Which <script> tags of a rendered page are md2doc's own: every one before
// the content column and every one after it. The document's own HTML is only
// ever inside `<main class="content">` … `</main>` (the TOC is built in the
// browser from the escaped section JSON, the title is escaped). Both anchors
// are the template's exact text around `${bodyHtml}` in lib/md2doc.js: the
// opening one with its newlines because the same words sit in a CSS comment
// earlier in the page, the closing one with the WaveDrom comment after it
// (LAST occurrence) so a `</main>` written in the document cannot end the
// region early. Without both anchors nothing is nonced: the page fails closed
// (no script runs) rather than open.
const CONTENT_OPEN = '\n<main class="content">\n';
const CONTENT_CLOSE = '</main>\n</div>\n\n<!-- WaveDrom -->';
// Adds the nonce to each <script> start tag of a chunk of markup, the way the
// browser's tokenizer finds them: a script's body ends at its first
// `</script`, and a <style> body or an HTML comment holds no tags. Script
// bodies are copied untouched (an inlined engine holds the text '<script' in
// its own string literals).
function nonceScriptTags(chunk, nonce) {
  const lower = chunk.toLowerCase();
  let out = '';
  let i = 0;
  for (;;) {
    const lt = lower.indexOf('<', i);
    if (lt === -1) break;
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      const stop = end === -1 ? chunk.length : end + 3;
      out += chunk.slice(i, stop); i = stop; continue;
    }
    const isScript = /^<script[\s>]/.test(lower.slice(lt, lt + 8));
    const isStyle = /^<style[\s>]/.test(lower.slice(lt, lt + 7));
    if (!isScript && !isStyle) { out += chunk.slice(i, lt + 1); i = lt + 1; continue; }
    const name = isScript ? 'script' : 'style';
    const gt = lower.indexOf('>', lt);
    if (gt === -1) break;
    const close = lower.indexOf('</' + name, gt);
    const stop = close === -1 ? chunk.length : close;
    out += chunk.slice(i, lt) + (isScript ? '<script nonce="' + nonce + '"' + chunk.slice(lt + 7, stop) : chunk.slice(lt, stop));
    i = stop;
  }
  return out + chunk.slice(i);
}
function nonceOwnScripts(html, nonce) {
  const a = html.indexOf(CONTENT_OPEN);
  const b = html.lastIndexOf(CONTENT_CLOSE);
  if (a === -1 || b === -1 || b < a) return html;
  return nonceScriptTags(html.slice(0, a), nonce) + html.slice(a, b) + nonceScriptTags(html.slice(b), nonce);
}

// v3.22.1 (batch 1, data safety): a file whose bytes are not UTF-8 (Big5,
// Shift-JIS, …) is never edited: decoding it folds every invalid sequence
// into U+FFFD, and the first save wrote those back, destroying every
// non-ASCII character. GET /edit/:id refuses to open it and /api/save refuses
// to overwrite it.
const { isUtf8Bytes } = require('../utf8.js');

// v3.22.1: a file the user marked read-only stays as it is. The rename below
// replaces a read-only file without a word (it needs only the folder to be
// writable), so the mode is asked first. On POSIX the write bits AND access()
// (a 0644 file owned by someone else); root passes access() for any file,
// which is why the bits are checked on their own too. On Windows node maps the
// read-only attribute to a mode without the 0o200 bit.
function isReadOnly(st, target) {
  if (process.platform === 'win32') return (st.mode & 0o200) === 0;
  if ((st.mode & 0o222) === 0) return true;
  try { fs.accessSync(target, fs.constants.W_OK); return false; } catch (e) { return true; }
}

// fsync is what makes "saved" survive a power cut: without it the rename can
// reach the disk before the bytes it names (ext4 / xfs delayed allocation),
// leaving an empty or partial file. A file system that cannot fsync this kind
// of file (EINVAL / ENOTSUP, seen on some network shares) is not an error.
// The WSL path (`lenient`) ignores every fsync error, as its in-place write
// always did: what the WSL file server answers is not ours to judge.
function fsyncBestEffort(fd, lenient = false) {
  try { fs.fsyncSync(fd); } catch (e) {
    if (lenient) return;
    if (!e || (e.code !== 'EINVAL' && e.code !== 'ENOTSUP' && e.code !== 'EISDIR')) throw e;
  }
}
function writeFileDurable(p, bytes, lenient = false) {
  const fd = fs.openSync(p, 'w');
  try {
    let off = 0;
    while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off);
    fsyncBestEffort(fd, lenient);
  } finally {
    fs.closeSync(fd);
  }
}
// The rename is an entry in the folder; on POSIX the folder itself is fsynced
// so the entry survives too. Windows cannot open a folder for this.
function fsyncDir(dir) {
  if (process.platform === 'win32') return;
  let fd;
  try {
    fd = fs.openSync(dir, 'r');
    fs.fsyncSync(fd);
  } catch (e) { /* best effort: not every file system allows it */ } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

// v3.22.0: how /api/save puts the new bytes on disk. Both ways first write
// the whole text to `<file>.md2doc-tmp` (fsynced since v3.22.1), so a failure
// part-way never leaves the user with neither version.
//   - The usual way renames that copy over the file: atomic, but the file
//     becomes a new inode, so it takes the new file's mode. On POSIX the old
//     mode is copied onto the copy first (a 0600 note stays 0600; before
//     v3.22.0 it came back 0644). Windows has no such mode to keep. Since
//     v3.22.1 the folder is fsynced after the rename (POSIX).
//   - In place (a file inside WSL opened by Windows node, `inPlace`): the
//     rename through the WSL file server reset the Linux mode (640 → 644,
//     measured on WSL 1 and WSL 2) and Windows cannot chmod it back, so the
//     file is overwritten and truncated through its own handle (same inode,
//     mode and owner) and the copy is removed afterwards. If that write
//     fails, the copy stays, and the error says where it is. Since v3.22.1 a
//     file with more than one hard link is written this way too: a rename
//     would detach this name from the others, which would keep the old text.
// v3.22.1: a symlink is resolved first (not for the WSL path: Windows cannot
// follow a WSL symlink anyway), so the copy goes beside the real file and the
// rename replaces the real file, not the link; before, the link became a
// plain file and its target kept the old text. A read-only file is refused
// (an Error with code 'EREADONLY'), nothing written.
// Returns the path really written.
function writeDocument(file, bytes, { inPlace = false } = {}) {
  let target = file;
  if (!inPlace) {
    try { target = fs.realpathSync(file); } catch (e) { target = file; }
  }
  let st = null;
  try { st = fs.statSync(target); } catch (e) { st = null; }
  if (st && isReadOnly(st, target)) {
    const err = new Error(target + ' is read-only');
    err.code = 'EREADONLY';
    throw err;
  }
  const keepInode = inPlace || (st !== null && st.nlink > 1);
  const tmp = target + '.md2doc-tmp';
  writeFileDurable(tmp, bytes, inPlace);
  if (!keepInode) {
    if (process.platform !== 'win32' && st) {
      try { fs.chmodSync(tmp, st.mode & 0o7777); } catch (e) { /* keep the default mode */ }
    }
    fs.renameSync(tmp, target);
    fsyncDir(path.dirname(target));
    return target;
  }
  try {
    const fd = fs.openSync(target, 'r+');
    try {
      let off = 0;
      while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off, off);
      fs.ftruncateSync(fd, bytes.length);
      try { fs.fsyncSync(fd); } catch (e) { /* best effort on a network file system */ }
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    throw new Error('could not write ' + target + ' (' + ((e && e.message) || e) + '); the new text is in ' + tmp);
  }
  fs.unlinkSync(tmp);
  return target;
}

// A UTF-8 byte order mark (Windows Notepad, PowerShell) is not text: left in, it
// hid the first line's `# ` or `---`. The page never sees it, and what is written
// starts with it exactly when the file it replaces does.
const textOf = (bytes) => bytes.toString('utf8').replace(/^\uFEFF/, '');
const bytesLike = (onDisk, text) => Buffer.from(
  (onDisk[0] === 0xEF && onDisk[1] === 0xBB && onDisk[2] === 0xBF ? '\uFEFF' : '') + text.replace(/^\uFEFF/, ''), 'utf8');

// v3.22.1 (batch 1): "keep my version" after a save conflict. The page's text
// goes to `<name>.conflict-<YYYYMMDD-HHMM>.md` beside the document (local
// time; `-2`, `-3`, … when that name is taken), never anywhere else: the name
// is built here from the document's own name, and the file is created with
// 'wx' in the document's real folder. Returns the name written.
function conflictCopyName(docPath, when, taken) {
  const base = path.basename(docPath).replace(/\.(md|markdown)$/i, '');
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = String(when.getFullYear()) + pad(when.getMonth() + 1) + pad(when.getDate()) +
    '-' + pad(when.getHours()) + pad(when.getMinutes());
  const first = base + '.conflict-' + stamp + '.md';
  if (!taken(first)) return first;
  for (let n = 2; n < 1000; n++) {
    const cand = base + '.conflict-' + stamp + '-' + n + '.md';
    if (!taken(cand)) return cand;
  }
  return null;
}
function writeConflictCopy(docPath, bytes, when = new Date()) {
  const dir = fs.realpathSync(path.dirname(docPath));
  const exists = (n) => fs.existsSync(path.join(dir, n));
  for (let attempt = 0; attempt < 5; attempt++) {
    const name = conflictCopyName(docPath, when, exists);
    if (name === null) break;
    const full = path.join(dir, name);
    let fd;
    try {
      fd = fs.openSync(full, 'wx');
    } catch (e) {
      if (e && e.code === 'EEXIST') continue; // lost a race: pick again
      throw e;
    }
    try {
      let off = 0;
      while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off);
      fsyncBestEffort(fd);
    } finally {
      fs.closeSync(fd);
    }
    fsyncDir(dir);
    return name;
  }
  throw new Error('no free conflict file name beside ' + docPath);
}

// v3.21.1: the edit page with the remembered theme written in. The attribute
// goes on <html> itself, so the first frame is already in that theme (nothing
// waits for a script), and the reader's localStorage boot script is replaced by
// one that tells lib/theme/runtime.js to post a change back to this server: a
// stale localStorage value from an earlier session on the same port must not
// override the stored choice.
const SERVER_THEME_SCRIPT = "<script>window.__md2docThemeStore='server';</script>";
function withStoredTheme(html, theme) {
  let out = html.replace(EARLY_SCRIPT, () => SERVER_THEME_SCRIPT);
  if (theme === 'dark') out = out.replace(/<html(?=[\s>])/, () => '<html data-md2doc-theme="dark"');
  return out;
}

function readJson(req, limitBytes = 50 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    // Accumulate raw Buffers and decode ONCE at the end. Per-chunk string
    // concatenation (`buf += chunk`) decodes each chunk independently, so a
    // multi-byte UTF-8 character straddling a TCP chunk boundary becomes
    // U+FFFD — on a multi-MB CJK document that silently corrupts one
    // character per unlucky chunk boundary (seen in the wild: 9 mangled
    // chars in one zero-edit save).
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      chunks.push(c);
      total += c.length;
      if (total > limitBytes) { reject(new Error('payload too large')); req.destroy(); }
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch (e) { reject(e); }
    });
  });
}

// DNS-rebinding defense. The content-type gate below stops a cross-site
// "simple" POST, but it cannot stop a request the browser believes is
// SAME-origin: a page on evil.com served with a 1-second-TTL A record can
// rebind that name to 127.0.0.1 and then POST to http://evil.com:PORT/... with
// a real application/json body. No preflight fires, the content-type check is
// satisfied, and the attacker is inside.
//
// What made that reachable is that a route needs no unguessable precondition.
// /api/save happens to have one — `baseMtimeMs` must equal the file's actual
// mtimeMs, a float an attacker cannot guess — but /api/asset needs only a
// `fileId` inside [0, absFiles.length), which is guessable in one try, and it
// WRITES FILES. So the check belongs at the front door rather than on the one
// route that happened to lack a second lock: the Host header is attacker-
// controlled in name only, since a rebinding attack must send the name it
// rebound, and that name is never a loopback literal.
//
// A missing Host is rejected too (HTTP/1.0 clients): this server is only ever
// addressed by lib/editor/open.js and a browser, both of which send one.
function hostIsLoopback(hostHeader, port) {
  if (typeof hostHeader !== 'string' || hostHeader === '') return false;
  const h = hostHeader.toLowerCase();
  const names = ['127.0.0.1', 'localhost', '[::1]'];
  for (const n of names) {
    if (h === n + ':' + port) return true;
    // A bare Host (no ':port') means the scheme's default port. Only accept it
    // when that is genuinely the port we are listening on.
    if (port === 80 && h === n) return true;
  }
  return false;
}

// v3.15.0 T4 (D12, R9): the diagram engines an edit page loads on demand
// (client.js ensureDiagramEngines()) — the page inlines them only when the
// document used them at load. The paths are lib/md2doc.js's own resolved ones
// (B2 fix round 1, R61: one resolver, not two). Read per request (a few MB, a
// handful of requests per session at most).
function diagramLibBody(name) {
  if (name === 'mermaid.js') {
    const p = diagramEnginePaths.mermaid;
    return p ? { type: 'application/javascript; charset=utf-8', body: fs.readFileSync(p, 'utf8') } : null;
  }
  if (name === 'wavedrom.js') {
    // The skin first: the library reads the WaveSkin global it defines.
    const skin = diagramEnginePaths.wavedromSkin;
    const lib = diagramEnginePaths.wavedrom;
    if (!skin || !lib) return null;
    return { type: 'application/javascript; charset=utf-8',
      body: fs.readFileSync(skin, 'utf8') + '\n' + fs.readFileSync(lib, 'utf8') };
  }
  if (name === 'katex.css') {
    const tag = buildKatexStyleTag();
    const open = tag.indexOf('>') + 1;
    const close = tag.lastIndexOf('</style>');
    return { type: 'text/css; charset=utf-8', body: tag.slice(open, close) };
  }
  if (name === 'katex.js') {
    // v3.29.0 (3a / 3b): the formula editors draw as the person types.
    return { type: 'application/javascript; charset=utf-8',
      body: fs.readFileSync(require.resolve('katex/dist/katex.min.js'), 'utf8') };
  }
  if (name === 'highlight.js') {
    return { type: 'application/javascript; charset=utf-8', body: require('../highlight.js').browserBundle() };
  }
  return null;
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(body);
}

// v3.22.1 (batch 1): the refusals. The API answers carry a code (tests and
// the page match it) and a short English message; what a person reads is the
// owner-approved Chinese (preview #i20 / #i21, 2026-12-16): the read-only card
// is drawn by client.js, the two pages below by this file.
const NOT_UTF8_MESSAGE = 'md2doc cannot edit this file: it is not UTF-8 text (Big5 or another encoding). Nothing was changed.';
const READ_ONLY_MESSAGE = 'This file is read-only. md2doc did not change it.';
const FORBIDDEN_TEXT = '這個編輯頁需要用 md2doc 開啟時的連結。請從 md2doc 重新開啟檔案。';
function escapeHtmlText(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// A file that is not UTF-8 but reads cleanly as Big5 (CP950): the text, or
// null. `fatal` makes any byte sequence Big5 does not define throw, so a
// file in some other encoding is never "converted" into nonsense; Node's full
// ICU (the default build, and the Windows zip's official node.exe) has it.
function decodeBig5(bytes) {
  try {
    const text = new TextDecoder('big5', { fatal: true }).decode(bytes);
    return text.indexOf('\uFFFD') === -1 ? text : null;
  } catch (e) {
    return null;
  }
}

// The standalone card pages (no editor on them): the not-UTF-8 page and the
// no-token page. Their colours are the reader's roles (THEME_TOKENS), light
// and dark, so they sit in the theme the edit page would have had.
const { THEME_TOKENS } = require('../theme/tokens.js');
const ICONS = require('./icons.js');
const CARD_ROLES = ['bg', 'strong', 'accent', 'ed-surface', 'ed-err', 'ed-ring', 'ed-shadow'];
function cardRoleVars(dark) {
  return CARD_ROLES.map((name) => {
    const t = THEME_TOKENS.find((r) => r.name === name);
    return '--md-' + name + ': ' + (dark ? t.dark : t.light[0]) + ';';
  }).join(' ');
}
const CARD_PAGE_CSS =
  ':root { ' + cardRoleVars(false) + ' }\n' +
  ':root[data-md2doc-theme="dark"] { ' + cardRoleVars(true) + ' }\n' +
  'html, body { margin: 0; background: var(--md-bg); color: var(--md-strong); }\n' +
  'body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Noto Sans TC", sans-serif; }\n' +
  '.ed-gate { position: fixed; left: 50%; top: 120px; transform: translateX(-50%); width: 520px; max-width: calc(100vw - 32px);' +
  ' box-sizing: border-box; background: var(--md-ed-surface); color: var(--md-strong); border-radius: 10px;' +
  ' box-shadow: inset 3px 0 0 var(--md-ed-err), 0 0 0 1px var(--md-ed-ring), 0 12px 32px var(--md-ed-shadow);' +
  ' padding: 20px 24px; font-size: 14px; line-height: 1.6; }\n' +
  '.ed-gate-title { display: flex; gap: 10px; align-items: center; font-size: 16px; font-weight: 600; }\n' +
  '.ed-gate-title svg { color: var(--md-ed-err); flex: none; }\n' +
  '.ed-gate p { margin: 10px 0; }\n' +
  '.ed-gate-actions { display: flex; gap: 8px; margin-top: 14px; flex-wrap: wrap; }\n' +
  '.ed-gate button { font: inherit; font-size: 13px; font-weight: 600; border: 0; border-radius: 6px; padding: 6px 14px;' +
  ' cursor: pointer; background: var(--md-accent); color: var(--md-ed-surface); }\n' +
  '.ed-gate button.alt { background: transparent; color: var(--md-strong); box-shadow: inset 0 0 0 1px var(--md-ed-ring); }\n' +
  '.ed-gate button:disabled { opacity: .6; cursor: default; }\n';
// theme: 'dark' | 'light' from the settings folder, or null to read the
// reader's localStorage choice (EARLY_SCRIPT) as the edit page does.
function sendCardPage(res, status, { title, theme, cardHtml, script }) {
  const nonce = crypto.randomBytes(18).toString('base64');
  const boot = theme ? '' : nonceScriptTags(EARLY_SCRIPT, nonce);
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-" + nonce + "'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
    'referrer-policy': 'no-referrer',
  });
  res.end('<!DOCTYPE html>\n<html lang="zh-Hant"' + (theme === 'dark' ? ' data-md2doc-theme="dark"' : '') + '><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + escapeHtmlText(title) + '</title>' + boot +
    '<style>' + CARD_PAGE_CSS + '</style></head><body>' + cardHtml +
    (script ? '<script nonce="' + nonce + '">' + script + '</script>' : '') + '</body></html>');
}

// #i20 (20B): the file is not UTF-8. No editor. When the bytes read cleanly
// as Big5 the page names it and offers to convert (the original kept
// byte for byte as `<file>.bak`); otherwise it only explains. 「關閉」
// closes the tab and, when no other tab of this session is open, the session.
function sendNotUtf8Page(res, file, fileId, theme, bytes) {
  const name = path.basename(file);
  const big5 = decodeBig5(bytes) !== null;
  const card = '<div class="ed-gate" role="alert" data-ed-gate="not-utf8">' +
    '<div class="ed-gate-title">' + ICONS.svg('file-warning', 22) + '<span>無法編輯 ' + escapeHtmlText(name) + '</span></div>' +
    '<p>這個檔案不是 UTF-8 編碼' + (big5 ? '（可能是 Big5）' : '') + '，直接編輯會損毀中文。</p>' +
    '<div class="ed-gate-actions">' +
    (big5 ? '<button type="button" data-ed-gate-convert>轉成 UTF-8 並開啟（原檔另存 .bak）</button>' : '') +
    '<button type="button" class="alt" data-ed-gate-close>關閉</button></div></div>';
  const script =
    "(function () {\n" +
    "  var post = function (p, body) { return fetch(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); };\n" +
    "  var convert = document.querySelector('[data-ed-gate-convert]');\n" +
    "  if (convert) convert.addEventListener('click', function () {\n" +
    "    convert.disabled = true;\n" +
    "    post('/api/convert-utf8', { fileId: " + JSON.stringify(fileId) + " }).then(function (r) {\n" +
    "      return r.json().then(function (j) { if (!r.ok) throw new Error(j.message || j.error || ('HTTP ' + r.status)); location.reload(); });\n" +
    "    }).catch(function (e) {\n" +
    "      convert.disabled = false;\n" +
    "      var p = document.querySelector('.ed-gate p'); p.textContent = p.textContent.split(' — ')[0] + ' — ' + e.message;\n" +
    "    });\n" +
    "  });\n" +
    "  document.querySelector('[data-ed-gate-close]').addEventListener('click', function () {\n" +
    "    post('/api/close-session', {}).catch(function () {}).then(function () { window.close(); });\n" +
    "  });\n" +
    "})();";
  sendCardPage(res, 422, { title: name + ' — md2doc', theme, cardHtml: card, script });
}
// No token: an HTML page for a browser that opened /edit/<i>, JSON for the API.
function sendForbidden(res, asPage, theme) {
  if (asPage) {
    return sendCardPage(res, 403, { title: 'md2doc', theme: theme || null,
      cardHtml: '<div class="ed-gate" role="alert" data-ed-gate="forbidden"><p>' + escapeHtmlText(FORBIDDEN_TEXT) + '</p></div>' });
  }
  return send(res, 403, { error: 'forbidden: no session token' });
}

// The one invariant that ties the two halves of the payload together: every
// block's line range must address a line that actually EXISTS in `lines`.
// blockmap.js derives ranges from marked's own tokenisation while `lines`
// comes from a regex split here, so the two can only agree while both use the
// SAME definition of a line terminator — and when they disagree the failure is
// silent and destructive (lineops.replaceLines() splices past the end of the
// array, deleting every line the block map thought was there). Throwing here
// turns that into the server route's 500 + the client's error banner, which is
// a document that will not open rather than a document that opens and then
// eats its own tail.
function assertBlockRangesFit(blocks, lines) {
  let maxEnd = 0;
  for (const b of blocks || []) if (b.endLine > maxEnd) maxEnd = b.endLine;
  if (maxEnd > lines.length) {
    throw new Error('block map is out of range: endLine ' + maxEnd +
      ' > ' + lines.length + ' lines (line-terminator handling disagrees with marked)');
  }
}

// F13: the never-opened grace deadline is deliberately its own constant, not
// connectionGraceMs (see that constant's own comment) reused. connectionGraceMs
// governs the gap between one /api/alive connection dropping and a
// replacement showing up once a real tab is confirmed to have existed at
// all. Before the URL is opened there is no connection to have dropped in
// the first place — the wait here is instead for a human to alt-tab to a
// browser, or, over SSH, copy the printed URL across to a local machine and
// load it there, which routinely takes longer than connectionGraceMs allows.
// Reusing connectionGraceMs for that wait would close sessions on people
// still reading the terminal output. Five minutes is chosen as a margin
// generous for that human handoff while still finite; test/cli-edit.test.js
// drives it through a shortened override — an unopened session still exits
// on its own, and a session opened partway through the grace window keeps
// working afterward.
const DEFAULT_NEVER_OPENED_GRACE_MS = 5 * 60 * 1000;

// v3.6.0: replaces idleTimeoutMs as the "is anyone still there" clock.
// idleTimeoutMs measured the gap since the last /api/ping — a plain
// setInterval(..., 10000) in client.js — and pings from a backgrounded
// (merely unfocused, tab still open) browser tab are throttled by the
// browser itself. MEASURED on this branch (see LIVENESS-REPORT.md): once
// Chrome's real background-timer throttling is allowed to engage — puppeteer
// disables it by default for automation stability, and the first measurement
// pass on this branch silently measured THAT instead — a backgrounded tab's
// 10s ping settled at roughly once per minute. 60s > the old 30,000ms
// default, so a tab the user had only alt-tabbed away from looked exactly
// like a closed one and the session was killed out from under a document
// still open on screen. A connection is not a timer, so it is not subject to
// that clamp: GET /api/alive holds its response open for as long as the tab
// (or this same document's tab, after a reload) keeps it open, and dropping
// to zero open connections is what this grace measures from.
//
// The grace itself exists for one trap: an F5 reload closes the old
// connection and opens a new one, and the two are NOT the same event — there
// is a real (if small) gap between them, during which the connection count is
// genuinely zero. Without a grace, every reload would kill the session.
// MEASURED (LIVENESS-REPORT.md, five consecutive page.reload() calls against
// a real headless Chrome hitting the real /api/alive route): the old
// connection's 'close' to the replacement connection's arrival ran
// 55-73ms, averaging 64ms. This default (5s) is roughly 70x that measured
// margin — headroom for a slower disk, a loaded machine, or a proxy in the
// path — while still closing a genuinely abandoned session within a few
// seconds rather than lingering. test/cli-edit.test.js and
// test/editor-server.test.js drive it through a shortened override, the same
// pattern DEFAULT_NEVER_OPENED_GRACE_MS above already uses.
const DEFAULT_CONNECTION_GRACE_MS = 5000;

// server.js sends one of these on every open /api/alive stream so an idle
// stream is never silently dropped by an intermediary (a corporate proxy, a
// misbehaving localhost tool) that closes connections it hasn't seen traffic
// on in a while, and so a half-open socket (the far end vanished without a
// TCP FIN, e.g. a laptop that lost power) is discovered on the next write
// rather than held forever. A bare SSE comment line (no `data:` field) is
// invisible to EventSource's onmessage — nothing to parse, nothing to react
// to, exactly the "the connection's mere existence is the signal" contract
// client.js documents at its own call site.
const ALIVE_KEEPALIVE_MS = 15000;

// T21 item 3: closing this server has to mean "stop serving now", not "stop
// serving once every open socket happens to go away". `server.close()` on its
// own does the latter: it stops accepting, then waits for the connections it
// already has. A browser handed the edit URL opens a socket it may never send
// a request on (a speculative preconnect), and such a socket is not one Node
// retires by itself — driven against `md2doc --edit` on this box with a
// viewer stub that opened one TCP connection to the port and sent no bytes,
// SIGINT printed cli.js's line and the process was still alive 10 s later,
// 3 runs of 3 — while the same runs with a viewer stub that connected and
// sent a request, and with `--no-open`, exited in 7-10 ms. The same hang
// reaches the idle and never-opened deadlines below, which have no second
// keystroke to rescue them, so every exit this file owns goes through here.
//
// closeAllConnections() lands the sockets that close() would wait on. It is
// Node >= 18.2; package.json's engines floor was >= 18 when this was written
// (>= 22.12.0 since v3.31.0), so the call is guarded rather than assumed; on
// an 18.0/18.1 runtime the behaviour was exactly what it was before this
// function existed.
function shutdownServer(server, reason) {
  // F13: name the reason before closing, so cli.js's listener (the process's
  // stdout writer) can print a line distinct from the other exits.
  if (reason) server.emit('md2doc-auto-close', reason);
  server.close();
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
}

// v3.22.1: the session cookie of each server this process is running, by
// port, for in-process callers that are not a browser and only know the port
// (the test helpers). Nothing in the product reads it; a server's entry goes
// when it closes.
const sessionCookies = new Map();
function sessionCookieFor(port) {
  return sessionCookies.get(port);
}

async function createEditorServer({
  files, neverOpenedGraceMs = DEFAULT_NEVER_OPENED_GRACE_MS,
  connectionGraceMs = DEFAULT_CONNECTION_GRACE_MS,
  clientJs = '', listenPort = 0,
  // v3.21.1: where the theme choice is remembered (lib/editor/settings.js).
  // null keeps the old per-origin localStorage: the CLI passes the real
  // folder, tests that build a server directly pass a temporary one or none.
  configDir = null,
  // v3.33.0: { current } turns on the Windows zip's 「有新版本」 check
  // (lib/editor/update-notice.js); its state lives in configDir's
  // settings.json. Only lib/editor/cli.js passes it, and only when the
  // launcher started it (MD2DOC_PORTABLE) and nobody switched it off.
  updateCheck = null,
  // v3.36.0: with updateCheck.root (the zip's folder) and updateCheck.install
  // ('install' | 'off' | 'unwritable', lib/editor/update-install.js
  // installMode), 「更新到 X.Y.Z」 installs in place through the launcher.
  // Test seam: { spawn, alive } replace starting md2doc.exe and the pid check.
  updateHooks = {},
  // v3.36.0 batch 2: a session started again after an update (lib/editor/cli.js,
  // MD2DOC_RESUME) keeps its old token, so the browser's cookie for this port
  // still opens it, and hands each page its place (`resume`: { absPath: note }).
  sessionToken: givenToken = null,
  resume = null,
  // v3.23.0 (perf): render each file once right after listen and hand that
  // render to the file's first GET /edit/:id when the file is unchanged.
  // lib/editor/cli.js turns it on; a server built without it renders on GET.
  prerender = false,
  // v3.26.0: test seams for POST /api/export and /api/export-open:
  // { copyFile, platform, spawnChild, tempRoot } go to lib/editor/export.js,
  // { openFile, reveal } replace the OS calls. The CLI passes none.
  exportHooks = {},
  // v3.30.0 (perf): draw the document's Mermaid at render time for the edit
  // page (see mermaidMemo below). lib/editor/cli.js turns it on, as it does
  // `prerender`; a server built without it (most tests) draws live, as before.
  mermaidBake = false,
  // Test seam: draw a render's missing diagrams before answering instead of
  // in the background, so a test sees the drawn page on its first GET.
  mermaidBakeWait = false,
  // Test seam: options of createDraftStore() (lib/editor/draft-store.js).
  draftHooks = {},
}) {
  const absFiles = files.map((f) => path.resolve(f));
  // v3.36.0: the zip's in-place update, when the launcher started this server.
  const installer = updateCheck && updateCheck.root && configDir
    ? createInstaller({ root: updateCheck.root, configDir, hooks: updateHooks }) : null;
  // v3.22.1 (batch 1): the session secret. The port is random but any local
  // process can find it, and before this every route answered whoever asked
  // (a curl POST /api/save, twice, overwrote a file: the 409 handed back the
  // mtime the second one needed). The launched URL carries it once
  // (`/edit/<i>?t=<token>`, urlFor); GET of that URL trades it for an
  // HttpOnly SameSite=Strict cookie and redirects to the clean URL, and every
  // other request needs the cookie. The cookie's name carries the port:
  // cookies are per host, not per port, so two sessions in one browser must
  // not overwrite each other's.
  const sessionToken = typeof givenToken === 'string' && /^[0-9a-f]{48}$/.test(givenToken)
    ? givenToken : crypto.randomBytes(24).toString('hex');
  // v3.36.0 batch 2: an update round this server takes part in (createRound).
  let updateRound = null;
  const sessionTokenBuf = Buffer.from(sessionToken);
  function tokenMatches(v) {
    if (typeof v !== 'string') return false;
    const b = Buffer.from(v);
    return b.length === sessionTokenBuf.length && crypto.timingSafeEqual(b, sessionTokenBuf);
  }
  function cookieValue(header, name) {
    if (typeof header !== 'string') return undefined;
    for (const part of header.split(';')) {
      const eq = part.indexOf('=');
      if (eq !== -1 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
    }
    return undefined;
  }
  let neverOpenedTimer = null;
  let started = false;
  // v3.6.0: the liveness mechanism. `aliveConnections` holds every currently
  // open GET /api/alive response, GLOBALLY across every tab and every file
  // this one server serves — `md2doc --edit a.md b.md` is one session, and
  // closing the tab for a.md must not tear down b.md's still-open tab, so
  // the decision that matters is "is the set empty", never "which file was
  // this connection for". `started` now means "at least one such connection
  // has ever been registered" — see registerAliveConnection() and
  // DEFAULT_NEVER_OPENED_GRACE_MS's own comment on why that boundary moved
  // off GET /edit/:id.
  // v3.17.3 A4: real paths of the files POST /api/asset wrote in this process.
  const writtenAssets = new Set();
  // v3.22.0: the second half of /api/save's conflict guard. For each file, the
  // SHA-256 of the bytes this server last handed out or wrote, keyed by the
  // mtimeMs it reported with them (GET /edit/:id, a 200 from /api/save). The
  // mtime compare alone trusts every outside edit to move the mtime, and
  // `touch -r` / `cp -p` / `rsync -t` put an old one back. Measured through
  // \\wsl.localhost on WSL 1 and WSL 2 (windows/wsl-smoke.js): Windows node saw
  // an edit made inside the distro move the mtime at once (no stale stat), but
  // an edit followed by `touch -r` reached the old mtime exactly, and only
  // this check refused the stale save. A save whose baseline matches the mtime
  // is still refused when the bytes on disk are not the bytes that baseline
  // was minted from.
  const baselineHashes = new Map(); // fileId -> Map(mtimeMs -> sha256 hex)
  // Bytes, not text: a decode would fold every invalid sequence into U+FFFD.
  function contentHash(bytes) {
    return crypto.createHash('sha256').update(bytes).digest('hex');
  }
  function rememberBaseline(fileId, mtimeMs, bytes) {
    let m = baselineHashes.get(fileId);
    if (!m) { m = new Map(); baselineHashes.set(fileId, m); }
    m.set(mtimeMs, contentHash(bytes));
    // Every open tab of this file holds one baseline; a handful is plenty
    // (Map keeps insertion order, so the oldest goes first).
    while (m.size > 32) m.delete(m.keys().next().value);
  }
  // One draft per page load, held while that page's /api/alive is open.
  const drafts = configDir ? draftStore.createDraftStore(Object.assign({ configDir, files: absFiles }, draftHooks)) : null;
  const aliveConnections = new Set();
  let shutdownGraceTimer = null;
  // Guards against the (already-benign, but worth making impossible on
  // purpose) case of two shutdown triggers landing close together — e.g. a
  // connection's 'close' event arriving from closeAllConnections() itself
  // while the process is already on its way out through srv.close().
  let closing = false;

  // v3.4.0 batch2 Task 6 — Ruling B2-2: watch every `.drawio`/`.xml` file the
  // CURRENTLY OPEN document references, and let /api/ping's already-firing
  // 10s heartbeat (see its own comment below) double as the staleness check,
  // rather than inventing a SEPARATE push transport for it. v3.6.0 DID add
  // one push transport to this stack — GET /api/alive, an SSE stream, but
  // only for session liveness (see registerAliveConnection() below and
  // DEFAULT_CONNECTION_GRACE_MS's comment for why polling could not do that
  // job). The reasoning that kept drawio staleness on polling is unchanged
  // and still applies to drawio specifically: a filesystem watch would need
  // one watcher per referenced file with no bound on how many a document can
  // reference, and the existing 10s heartbeat already has a client on the
  // other end of it for a different reason, so riding it costs nothing extra
  // beyond the stat calls in checkDrawioStale() below.
  //
  // TWO maps, and the split is the whole point of fix round 1:
  //
  //   drawioWatch   fileId -> { refs }.  WHAT THE LAST BAKE RESOLVED.
  //                 The list of absolute paths that render actually resolved,
  //                 i.e. the only paths worth stat'ing for this document.
  //                 Fix round 2 (re-review G13): this used to carry a
  //                 `stamps` Map as well, which nothing ever read — the new
  //                 tab's baseline comes from trackDrawioRefs()'s RETURN
  //                 value, handed straight to registerDrawioClient() in the
  //                 same expression. Dead state in a freshly written
  //                 mechanism is a maintenance trap, so it is gone; the stamp
  //                 lib/md2doc.js takes before the bake (review F4) still
  //                 travels, just not through here.
  //
  //   drawioClients clientKey -> { fileId, stamps, pending, lastSeen }.
  //                 WHAT ONE BROWSER TAB IS ACTUALLY SHOWING. Review F3: the
  //                 baseline used to be per-file, so with two tabs open on one
  //                 document the first to ping consumed the one signal and the
  //                 second sat on a stale diagram looking perfectly healthy.
  //                 A tab gets its id minted by GET /edit/:id — the same
  //                 response that paints its DOM — so its baseline is exactly
  //                 the bytes it is displaying, with no window in which
  //                 another tab's render could seed it wrong.
  //
  // Review F2's invariant: a client's `stamps` advances ONLY when that client
  // has told us its DOM now shows those bytes. Until then every heartbeat
  // keeps reporting the same staleness, so every one of the client's bail
  // paths (network error, mid-gesture DOM, focus inside the block, …) really
  // does get retried on the next tick instead of losing the change forever.
  const drawioWatch = new Map();
  const drawioClients = new Map();
  // The token that identifies a CONTENT VERSION, not a ping. Minted once per
  // (client, observed stamp set) and repeated verbatim on every later ping
  // that still sees the same bytes — if it were per-ping, a refresh that took
  // longer than one 10s beat would always ack a token the server had already
  // superseded, and the pair would never converge.
  let drawioTokenSeq = 0;
  let drawioLastSweep = 0;
  // 10 minutes = 60 missed heartbeats. A tab that has not pinged in that long
  // is closed (or its machine slept); keeping its entry would leak one small
  // object per tab ever opened for the life of the server process.
  const DRAWIO_CLIENT_IDLE_MS = 10 * 60 * 1000;

  function drawioClientKey(fileId, clientId) {
    if (typeof clientId !== 'string' || clientId === '') return null;
    if (typeof fileId !== 'number' || !isFinite(fileId)) return null;
    return String(fileId) + '\u0000' + clientId;
  }

  function sweepDrawioClients(now) {
    if (now - drawioLastSweep < 60 * 1000) return;
    drawioLastSweep = now;
    for (const [k, c] of drawioClients) {
      if (now - c.lastSeen > DRAWIO_CLIENT_IDLE_MS) drawioClients.delete(k);
    }
  }

  // Fix round 2 (re-review G5). A tab that is still talking to us is alive by
  // definition, so a well-formed clientId with no entry gets one back rather
  // than being answered 204 forever with no signal and no route back but a
  // reload. Reachable the moment a laptop sleeps or a background tab's timers
  // are frozen for longer than the sweep window — and before this, the tab's
  // own returning heartbeat was what deleted it (the sweep ran BEFORE the
  // lastSeen refresh), so the failure mode was silent, permanent, and caused
  // by the recovery attempt itself.
  //
  // Seeded with an EMPTY stamp map on purpose, not with the last bake's: we
  // do not know what that tab's DOM is showing, and an empty baseline makes
  // the next check report stale, which costs one re-render the client then
  // acks. Wrong in the safe direction (one redundant bake) instead of the
  // unsafe one (a tab that silently never updates again).
  //
  // Fix round 3 (re-review2 H4): the bound is EVICT-OLDEST, applied at BOTH
  // doors. Round 2 capped only the ping door and refused past the cap, which
  // was wrong twice over: `GET /edit/:id` wrote into the same map with no
  // check at all, and refusing meant that once 64 entries accumulated, a
  // genuinely swept live tab could never re-register — G5's own guard rail
  // reintroducing exactly the silent deafness G5 was raised about. Dropping
  // the least-recently-seen entry instead keeps the map at <= MAX from both
  // doors AND never turns a live tab away: the entry we drop is by
  // construction the one that has gone quietest.
  //
  // WHAT THIS BOUNDS, EXACTLY (fix round 4, re-review3 M3 — the sentence this
  // replaces claimed more than the code delivers): **the map, not the render
  // load.** Round 2's refuse-at-cap did cap the bakes a fresh-id-per-ping
  // caller could provoke — past 64 ids it answered a bare 204, so no token and
  // no `/api/render` followed. Evict-oldest removes that ceiling on purpose:
  // a caller rotating a new id every ping now gets `{stale, token}` every
  // time and can drive `/api/render` — and therefore headless-Chromium bakes
  // — without bound. That trade is deliberate, because the refusal it removes
  // is exactly what made a swept live tab permanently deaf, and availability
  // for the real tab is worth more here than a ceiling on a caller that is
  // already inside the loopback-only, Host-checked front door (see the
  // DNS-rebinding note above `hostIsLoopback`). Recorded as a known
  // limitation rather than guarded: every guard added to this mechanism so
  // far has produced the next round's finding.
  const DRAWIO_CLIENT_MAX = 64;
  function makeRoomForDrawioClient() {
    while (drawioClients.size >= DRAWIO_CLIENT_MAX) {
      let oldestKey = null, oldestSeen = Infinity;
      for (const [k, c] of drawioClients) {
        if (c.lastSeen < oldestSeen) { oldestSeen = c.lastSeen; oldestKey = k; }
      }
      if (oldestKey === null) return;   // unreachable while size > 0
      drawioClients.delete(oldestKey);
    }
  }
  function ensureDrawioClient(fileId, clientId, now) {
    const key = drawioClientKey(fileId, clientId);
    if (key === null) return null;
    let c = drawioClients.get(key);
    if (c) { c.lastSeen = now; return c; }
    if (!drawioWatch.has(fileId)) return null;
    makeRoomForDrawioClient();
    c = { fileId, stamps: new Map(), pending: null, lastSeen: now };
    drawioClients.set(key, c);
    return c;
  }

  // Called after every render that actually re-reads the source markdown
  // (GET /edit/:id and POST /api/render both call renderMarkdown() fresh).
  // Records WHAT WAS BAKED; deliberately does NOT touch any client's
  // baseline — that is review F2's invariant, and the trap F2 names is
  // exactly this function: /api/render runs BEFORE the client has decided
  // whether it can apply the result, so advancing anything here would lose
  // every post-response bail.
  function trackDrawioRefs(fileId, refs) {
    const list = Array.isArray(refs) ? refs : [];
    const paths = [];
    const stamps = new Map();
    for (const r of list) {
      const abs = r && typeof r.path === 'string' ? r.path : null;
      if (!abs || stamps.has(abs)) continue;
      paths.push(abs);
      stamps.set(abs, r.stamp === undefined ? null : r.stamp);
    }
    drawioWatch.set(fileId, { refs: paths });
    return stamps;
  }

  function registerDrawioClient(fileId, stamps) {
    const clientId = crypto.randomBytes(12).toString('hex');
    const key = drawioClientKey(fileId, clientId);
    if (key === null) return clientId;   // unreachable today; never key on null
    const now = Date.now();
    makeRoomForDrawioClient();           // H4: this door is bounded too
    drawioClients.set(key, {
      fileId, stamps: new Map(stamps), pending: null, lastSeen: now,
    });
    sweepDrawioClients(now);             // G5: after the write, never before
    return clientId;
  }

  function sameStamps(a, b) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a) { if (!b.has(k) || b.get(k) !== v) return false; }
    return true;
  }

  // (a) requirement: a document with no drawio references must cost this
  // heartbeat NOTHING beyond the Map lookups below — zero fs.statSync calls,
  // same as the bare 204 this replaces. Only a document that actually has
  // `refs.length > 0` pays for the stat loop that follows.
  //
  // Returns the token to hand the client, or null for "nothing stale".
  function checkDrawioStale(fileId, clientId) {
    const state = drawioWatch.get(fileId);
    if (!state || state.refs.length === 0) return null;
    const key = drawioClientKey(fileId, clientId);
    if (key === null) return null;
    const c = drawioClients.get(key);
    // An unknown client here is one touchDrawioClient() declined to
    // (re-)register: a page from before this feature (no clientId at all), a
    // malformed id, or a fileId this server never rendered. It gets the old
    // bare 204 rather than a signal it has no baseline to interpret. Note
    // that hitting DRAWIO_CLIENT_MAX is NOT one of those cases any more —
    // see makeRoomForDrawioClient() (re-review2 H4).
    if (!c) return null;
    const now = new Map();
    let changed = false;
    for (const p of state.refs) {
      const st = drawioLib.drawioStampOf(p);
      now.set(p, st);
      if (c.stamps.get(p) !== st) changed = true;
    }
    if (!changed) { c.pending = null; return null; }
    if (c.pending && sameStamps(c.pending.stamps, now)) return c.pending.id;
    drawioTokenSeq += 1;
    c.pending = { id: 'd' + drawioTokenSeq, stamps: now };
    return c.pending.id;
  }

  // Keeps a live tab out of the idle sweep above (re-registering it if the
  // sweep already got there — G5), and is the one place the sweep is actually
  // driven from: the heartbeat is the only thing that fires often enough to
  // be worth hanging it on, and it is throttled to at most once a minute
  // inside sweepDrawioClients().
  //
  // ORDER IS LOAD-BEARING: ensure/touch first, sweep second. The other way
  // round, a tab returning from a >10-minute freeze is deleted by the very
  // ping it sent to say it was back.
  function touchDrawioClient(fileId, clientId) {
    const now = Date.now();
    ensureDrawioClient(fileId, clientId, now);
    sweepDrawioClients(now);
  }

  // The client's half of F2's invariant: it sends back the token it was given
  // ONLY after its DOM really carries that render. Anything less than a
  // complete apply (a block skipped because the user's focus was inside it,
  // a mid-gesture DOM, a failed fetch) sends nothing, so `stamps` stays put
  // and the very next heartbeat reports the same staleness again.
  function ackDrawioApplied(fileId, clientId, token) {
    if (typeof token !== 'string' || token === '') return;
    const key = drawioClientKey(fileId, clientId);
    if (key === null) return;
    const c = drawioClients.get(key);
    if (!c || !c.pending || c.pending.id !== token) return;
    c.stamps = c.pending.stamps;
    c.pending = null;
  }

  // Fires shutdownServer() at most once, regardless of which of this file's
  // several deadlines got there first (see `closing`'s own comment above).
  function shutdownOnce(server, reason) {
    if (closing) return;
    closing = true;
    cancelShutdownGrace();
    shutdownServer(server, reason);
  }

  function cancelShutdownGrace() {
    if (shutdownGraceTimer) { clearTimeout(shutdownGraceTimer); shutdownGraceTimer = null; }
  }

  // Armed the moment `aliveConnections` drops to zero, cancelled the moment
  // a new one arrives (registerAliveConnection() below calls
  // cancelShutdownGrace() unconditionally on every new connection, whether or
  // not a grace timer happens to be running). This is the trap named in the
  // design doc: an F5 reload closes the old /api/alive stream and opens a
  // fresh one, and those are two SEPARATE events with a real gap between
  // them — without this grace, every reload would read as "the tab closed"
  // and kill the session out from under the user mid-refresh. See
  // DEFAULT_CONNECTION_GRACE_MS's own comment for the measurement that sized
  // the default.
  function armShutdownGrace(server) {
    if (shutdownGraceTimer || closing) return;
    shutdownGraceTimer = setTimeout(() => {
      shutdownGraceTimer = null;
      // Re-check rather than trust the callback firing at all means "still
      // zero": a connection could have registered and then, in a pathological
      // fast sequence, this timer's callback could still be queued from
      // before that registration cancelled it. Belt-and-braces; cheap.
      if (aliveConnections.size > 0) return;
      shutdownOnce(server, 'idle');
    }, connectionGraceMs);
    if (shutdownGraceTimer.unref) shutdownGraceTimer.unref();
  }

  // Registers one open GET /api/alive response as "this tab is here". Every
  // call cancels any pending shutdown grace FIRST — a fresh connection is by
  // definition proof the session should stay up, whether it is genuinely the
  // first tab, a second tab, or a reload's replacement for one that just
  // dropped. `started` flips here rather than on GET /edit/:id — see
  // DEFAULT_NEVER_OPENED_GRACE_MS's comment on why the "was this session ever
  // really opened" boundary is a live connection now, not the HTML request
  // that precedes it by however long the browser takes to run client.js.
  // v3.36.0 batch 2: tells this server's open pages something about an update
  // round, as an `md2doc-update` event on their /api/alive streams.
  function broadcastUpdate(msg) {
    const line = 'event: md2doc-update\ndata: ' + JSON.stringify(msg) + '\n\n';
    aliveConnections.forEach((r) => { try { r.write(line); } catch (e) { /* closing */ } });
  }
  function roundPrepare(id, version) {
    const open = new Set();
    aliveConnections.forEach((r) => { if (Number.isInteger(r._md2docAliveFileId)) open.add(r._md2docAliveFileId); });
    updateRound = createRound(id, [...open]);
    broadcastUpdate({ type: 'prepare', id, version });
    return { ok: true, pages: open.size };
  }
  function roundView(id) {
    return updateRound && updateRound.id === id ? updateRound.view() : { id, done: false, states: [], resume: {} };
  }
  function roundAbort(id) {
    if (updateRound && (!id || updateRound.id === id)) {
      updateRound = null;
      broadcastUpdate({ type: 'abort', id });
    }
    return { ok: true };
  }

  function registerAliveConnection(server, res, fileId, clientId) {
    cancelShutdownGrace();
    started = true;
    // Stashed on the response object itself rather than threaded through a
    // second Map: nothing in the closing decision reads these back (see this
    // function's own comment), so a real diagnostic (a future `/api/debug`,
    // a log line) is the only consumer, and it already has `res` in hand.
    res._md2docAliveFileId = fileId;
    res._md2docAliveClientId = clientId;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-store',
      connection: 'keep-alive',
    });
    // Flushes the headers immediately rather than waiting for the first
    // keepalive tick — the client's EventSource does not consider the
    // connection open (readyState transitions to OPEN) until bytes arrive.
    res.write(': connected\n\n');
    aliveConnections.add(res);
    const draftId = drafts && draftStore.ID_RE.test(clientId || '') && absFiles[fileId] ? clientId : null;
    if (draftId) drafts.hold(absFiles[fileId], draftId);
    const keepalive = setInterval(() => {
      // A write to an already-gone socket throws; the 'close' listener below
      // is what actually tears this connection's bookkeeping down; this
      // catch only stops that throw from reaching an uncaught spot on a beat
      // that lost a race against the socket's own teardown.
      try { res.write(': keepalive\n\n'); } catch (e) { /* 'close' handles cleanup */ }
    }, ALIVE_KEEPALIVE_MS);
    if (keepalive.unref) keepalive.unref();
    res.on('close', () => {
      clearInterval(keepalive);
      if (!aliveConnections.has(res)) return; // already handled (e.g. shutdown path)
      aliveConnections.delete(res);
      if (draftId && ![...aliveConnections].some((o) => o._md2docAliveClientId === draftId)) drafts.release(draftId);
      if (updateRound && Number.isInteger(fileId) && ![...aliveConnections].some((o) => o._md2docAliveFileId === fileId)) updateRound.gone(fileId);
      if (aliveConnections.size === 0) armShutdownGrace(server);
    });
  }

  // Graphviz preview runs in a worker thread, created on the first request.
  const dotPreview = createDotPreview();
  // v3.23.0 (perf): every edit-mode render of this session shares one bake
  // browser (launched on the first draw.io reference, kept while idle, closed
  // with the server, relaunched after a crash) and one memo of baked draw.io
  // SVGs keyed by the file's SHA-256, so /api/render re-bakes only a .drawio
  // file whose bytes changed. The staleness heartbeat is untouched: each
  // render still reads and stamps every referenced file (drawioRefs).
  const bakeBrowser = createBakeBrowser();
  const drawioMemo = drawioLib.createSvgMemo();
  // v3.30.0 (perf): and one memo of baked Mermaid (light + dark by source),
  // drawn in the same bake browser (lib/mermaid-bake.js): the page shows them
  // as the reader does and ships no engine when every diagram is baked.
  const mermaidMemo = (mermaidBake || mermaidBakeWait) ? createMermaidMemo() : null;
  if (mermaidMemo && mermaidBakeWait) mermaidMemo.waitForBake = true;
  function renderEdit(mdText, file, partsOnly) {
    return renderMarkdown(mdText, file, { editMode: true, drawioMemo, mermaidMemo, browserRef: bakeBrowser, partsOnly: !!partsOnly });
  }
  // v3.30.0 (perf): the renders /api/render sent, by the `render` number it
  // answered with, the last RENDERS_KEPT per file. A page names the one it
  // holds as `base` and gets a delta against it (lib/editor/render-delta.js);
  // a base no longer kept (or never sent) gets the full render. Shared by
  // every tab on the file: the numbers are unique per server.
  const RENDERS_KEPT = 8;
  const sentRenders = new Map();      // fileId -> Map(render -> { parts, blocks, toc })
  let renderSeqNo = 0;
  const renderDeltaStats = { full: 0, delta: 0, refused: 0 };   // read by tests
  function keepRender(fileId, r) {
    let m = sentRenders.get(fileId);
    if (!m) { m = new Map(); sentRenders.set(fileId, m); }
    const no = ++renderSeqNo;
    m.set(no, r);
    while (m.size > RENDERS_KEPT) m.delete(m.keys().next().value);
    return no;
  }
  function renderAnswer(fileId, base, r) {
    const render = keepRender(fileId, r);
    const m = sentRenders.get(fileId);
    const baseR = (Number.isInteger(base) && m) ? m.get(base) : null;
    if (baseR) {
      const d = renderDelta.encode(baseR, r);
      if (d && renderDelta.decodesTo(baseR, d, r)) {
        renderDeltaStats.delta++;
        return { render, base, delta: d };
      }
      renderDeltaStats.refused++;
    }
    renderDeltaStats.full++;
    return { parts: r.parts, blocks: r.blocks, toc: r.toc, render };
  }
  // v3.23.0 (perf): prerender. fileId -> { hash, mtimeMs, promise, expires }.
  // Used by the first GET of that file only, and only while the file's bytes
  // and mtime are the ones rendered and every draw.io file it references
  // still has the stamp the render took; otherwise that GET renders afresh.
  // PRERENDER_TTL_MS bounds what else could have moved under it (an image
  // the page inlines): a GET later than that renders afresh too.
  const PRERENDER_TTL_MS = 30 * 1000;
  const prerenders = new Map();
  let prerendersServed = 0;           // read by test/editor-server.test.js
  let prerendersStarted = null;       // Promise: every prerender settled
  function startPrerender(fileId) {
    const file = absFiles[fileId];
    let bytes, mtimeMs;
    try {
      bytes = fs.readFileSync(file);
      mtimeMs = fs.statSync(file).mtimeMs;
    } catch (_) { return; }
    if (!isUtf8Bytes(bytes)) return;   // v3.22.1: GET /edit refuses it anyway
    const promise = renderEdit(textOf(bytes), file);
    promise.catch(() => {});   // the GET renders afresh on a failure
    const entry = { hash: contentHash(bytes), mtimeMs, promise };
    prerenders.set(fileId, entry);
    const timer = setTimeout(() => { if (prerenders.get(fileId) === entry) prerenders.delete(fileId); }, PRERENDER_TTL_MS);
    if (timer.unref) timer.unref();
  }
  async function takePrerender(fileId, mdBytes, mtimeMs) {
    const entry = prerenders.get(fileId);
    if (!entry) return null;
    prerenders.delete(fileId);
    if (entry.mtimeMs !== mtimeMs || entry.hash !== contentHash(mdBytes)) return null;
    let rendered;
    try { rendered = await entry.promise; } catch (_) { return null; }
    const refsCurrent = (rendered.drawioRefs || []).every((r) => drawioLib.drawioStampOf(r.path) === r.stamp);
    if (!refsCurrent) return null;
    // v3.30.0: rendered while its Mermaid was still being baked, and the bake
    // has filed them all since: a fresh render serves them drawn (and the page
    // no engine). While it is still running, the prerender is served as it is
    // and the page draws those live, as before v3.30.0.
    const pend = rendered.mermaidPending || [];
    if (mermaidMemo && pend.length && pend.every((src) => mermaidMemo.get(src) !== undefined)) return null;
    prerendersServed++;
    return rendered;
  }
  // v3.26.0: the files /api/export wrote, by the id it answered.
  const exported = new Map();
  let exportSeq = 0;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');

      // FIRST, ahead of every route including GET /edit/:id — see
      // hostIsLoopback() above for the attack this closes. Placed here rather
      // than on /api/asset alone: that route is merely where it was reachable,
      // not where the hole is.
      const addr = server.address();
      if (!hostIsLoopback(req.headers.host, addr && addr.port)) {
        return send(res, 403, { error: 'forbidden host' });
      }

      const editMatch = url.pathname.match(/^\/edit\/(\d+)$/);

      // v3.22.1: the session token (see sessionToken). The launched URL's
      // `?t=` is traded for the cookie, then the address bar is cleaned by a
      // redirect, so the token is not left in history or a bookmark.
      const cookieName = 'md2doc-' + (addr && addr.port);
      if (req.method === 'GET' && editMatch && url.searchParams.has('t')) {
        if (!tokenMatches(url.searchParams.get('t'))) return sendForbidden(res, true, configDir ? settings.readTheme(configDir) : null);
        res.writeHead(302, {
          location: url.pathname,
          'set-cookie': cookieName + '=' + sessionToken + '; HttpOnly; SameSite=Strict; Path=/',
          'cache-control': 'no-store',
          'referrer-policy': 'no-referrer',
        });
        return res.end();
      }
      if (!tokenMatches(cookieValue(req.headers.cookie, cookieName))) {
        return sendForbidden(res, req.method === 'GET' && !!editMatch, configDir ? settings.readTheme(configDir) : null);
      }
      // v3.31.0: no route serves an image (every local picture is inlined as
      // a data: URI at render time), so an image fetch is a document's <img>
      // pointing at this server, which the page's img-src cannot refuse
      // (http: there lets URL images load and matches this origin too; see
      // editPageCsp). It is answered 404 before it reaches any route, e.g.
      // /api/alive, with the session cookie it carries.
      if (req.headers['sec-fetch-dest'] === 'image') {
        return send(res, 404, { error: 'not found' });
      }

      // Cross-origin defense for every state-changing POST route: a
      // cross-site "simple" POST (form submission, no CORS preflight) cannot
      // set a non-simple content-type header like application/json, so
      // requiring it here means a browser blocks the request before it ever
      // reaches this server — this server never sends CORS headers, so the
      // browser would otherwise let the request fire-and-forget cross-origin.
      // /api/ping is included; lib/editor/client.js's fetch calls already
      // send this header for render, save, and ping.
      // v3.1.0: '/api/asset' is in this set for the same reason the other
      // three are, and more urgently — it is the only route that CREATES a
      // file. A route left out of this set has NO cross-origin defense at
      // all: any page the user happens to be browsing while `md2doc --edit`
      // is running could fire a cross-site "simple" POST at every candidate
      // localhost port and write to disk.
      const STATE_CHANGING_POST_PATHS = new Set(['/api/render', '/api/save', '/api/ping', '/api/asset', '/api/preview', '/api/theme', '/api/update', '/api/save-conflict', '/api/convert-utf8', '/api/close-session', '/api/export', '/api/export-open', '/api/review',
        '/api/update/start', '/api/update/status', '/api/update/cancel', '/api/update/clear', '/api/update/apply',
        '/api/update/prepare', '/api/update/prepared', '/api/update/round', '/api/update/abort', '/api/update/shutdown', '/api/resume-ack',
        ...draftStore.ROUTES]);
      // v3.17.3 A4: DELETE /api/asset is state-changing too; it gets the same
      // content-type gate (the client sends it with the fetch).
      if ((req.method === 'POST' && STATE_CHANGING_POST_PATHS.has(url.pathname)) ||
          (req.method === 'DELETE' && url.pathname === '/api/asset')) {
        const contentType = String(req.headers['content-type'] || '');
        if (!/^application\/json\b/i.test(contentType)) {
          return send(res, 415, { error: 'content-type must be application/json' });
        }
      }

      if (req.method === 'GET' && editMatch) {
        const fileId = Number(editMatch[1]);
        const file = absFiles[fileId];
        if (!file || !fs.existsSync(file)) return send(res, 404, { error: 'unknown file' });
        const mdBytes = fs.readFileSync(file);
        if (!isUtf8Bytes(mdBytes)) {
          return sendNotUtf8Page(res, file, fileId, configDir ? settings.readTheme(configDir) : null, mdBytes);
        }
        const mdText = textOf(mdBytes);
        const mtimeMs = fs.statSync(file).mtimeMs;
        rememberBaseline(fileId, mtimeMs, mdBytes);
        // EOL 偵測與拆行：lines 內部一律不含 \r（spec §3.11）。只有
        // /api/save 會把它接回檔案原本的 EOL；/api/render 一律用 \n。
        //
        // 三種終止符，不是兩種（T7）：marked 的 preprocess 把裸 \r 正規化成
        // \n（實測 marked 14：'# H\rpara\r' → heading + paragraph 兩個
        // token），所以 blockmap 會給出「第 2 行」這種行號；而 /\r\n|\n/
        // 不拆裸 \r，`lines` 只有一個元素。行號與 lines 脫鉤之後，任何
        // commit 的 replaceLines() 都會把 startLine 之後的內容整段吃掉——
        // 實測 '# H\rpara\r' 編輯第一個 block 之後 'para' 直接消失。
        // 拆行規則必須跟 marked 的換行定義一致。
        //
        // 多數決，不是「有 CRLF 就算 CRLF」（final review I3）：save 會把
        // `lines` 全部用同一個 eol 接回去，所以一萬行的 LF 檔裡混進一行
        // CRLF，舊式偵測會在第一次存檔時把一萬行全部改寫成 CRLF ——
        // 直接違反 spec §3.11 第 4 點「commit 範圍以外的行保留原位元組」。
        // 多數決把損害限制在少數派那幾行。平手時取 LF（git / POSIX 預設）。
        // 用「\n 總數 − CRLF 數」算裸 LF，而不是 /(^|[^\r])\n/g：後者是
        // non-overlapping 比對，連續空行的第二個 \n 會被前一次比對吃掉的
        // 字元擋掉而漏數。減法沒有這個誤差。
        //
        // 裸 \r 也進多數決，理由跟上一段同一條：既然現在會拆它，一個純
        // CR 檔（classic Mac）就會在第一次存檔時被整份改寫成 LF——正是
        // §3.11 第 4 點禁止的事。平手一律 LF。
        const lfTotal = (mdText.match(/\n/g) || []).length;
        const crTotal = (mdText.match(/\r/g) || []).length;
        const crlfCount = (mdText.match(/\r\n/g) || []).length;
        const bareLf = lfTotal - crlfCount;
        const bareCr = crTotal - crlfCount;
        // Strict > on every comparison, so ANY tie falls through to LF — which
        // is what the paragraph above promises. `>=` against bareCr handed a
        // CR/CRLF tie to CRLF and contradicted it. Nothing else moves: a
        // pure-CRLF file has bareCr === 0.
        const eol = (crlfCount > bareLf && crlfCount > bareCr) ? '\r\n'
          : (bareCr > bareLf && bareCr > crlfCount) ? '\r'
          : '\n';
        const { html, blocks, drawioRefs } =
          (await takePrerender(fileId, mdBytes, mtimeMs)) || (await renderEdit(mdText, file));
        // Fix round 1 (review F3): mint this TAB's own staleness baseline from
        // the very render that is about to paint it. Per-tab, not per-file —
        // two tabs on one document must each get told about an external edit.
        const drawioClientId = registerDrawioClient(fileId, trackDrawioRefs(fileId, drawioRefs));
        const lines = mdText.split(/\r\n|\r|\n/);
        assertBlockRangesFit(blocks, lines);
        // v3.27.0 (2): `filePath`, the file's absolute path, for the toolbar's
        // file name (its basename) and that name's tooltip (the whole path).
        // v3.26.0: fileName also names the 匯出 menu's files (<name>.pdf / .html).
        const payload = JSON.stringify({
          fileId, mtimeMs, eol, lines, blocks, drawioClientId, filePath: file,
          // v3.22.1: the name the page's downloads and conflict copies use.
          fileName: path.basename(file),
          // v3.54.0: whether there are review comments to ask for (docs/claude/review.md).
          hasReview: fs.existsSync(reviewFile.fileOf(file)),
          // v3.33.0: the running version and the remembered check state, or
          // null (npm installs, tests, a switched-off zip): no banner, no request.
          // v3.36.0: `install` says what 「更新到」 may do here, `progress` is an
          // update already under way (or staged, or failed) in this folder.
          update: updateCheck && configDir ? { current: updateCheck.current, state: settings.readUpdate(configDir),
            install: installer ? (updateCheck.install || 'off') : 'off', progress: installer ? installer.status() : null,
            drive: installer && /^[A-Za-z]:/.test(updateCheck.root) ? updateCheck.root[0].toUpperCase() + ':' : '這個磁碟' } : null,
          // v3.36.0 batch 2: where this page was before an update (a new tab
          // when the old one could not be reused; the old tab has its own copy).
          resume: resume && resume[file] ? resume[file] : null,
          drafts: !!drafts,
        });
        // v3.22.1: every script md2doc puts on the page carries this nonce
        // (editPageCsp). The engines and modules below, and the template's own
        // scripts through nonceOwnScripts(); the document's HTML never does.
        const nonce = crypto.randomBytes(18).toString('base64');
        const N = nonceAttr(nonce);
        const inject =
          `<style>\n${REVIEW_CSS}</style>\n` +
          `<script${N}>window.__ED__ = ${payload.replace(/</g, '\\u003c')}</script>\n` +
          `<script${N}>${LINEOPS_SRC}</script>\n` +
          `<script${N}>${DOC_STATE_SRC}</script>\n` +
          `<script${N}>${RENDER_STATE_SRC}</script>\n` +
          `<script${N}>${FLIGHT_STATE_SRC}</script>\n` +
          `<script${N}>${MARKED_SRC}</script>\n` +
          `<script${N}>${CAPTIONS_SRC}</script>\n` +
          `<script${N}>${NUMBERING_SRC}</script>\n` +
          `<script${N}>${INLINE_MD_SRC}</script>\n` +
          `<script${N}>${KEEP_MD_SRC}</script>\n` +
          `<script${N}>${TABLE_MD_SRC}</script>\n` +
          `<script${N}>${LIST_MD_SRC}</script>\n` +
          `<script${N}>${HISTORY_SRC}</script>\n` +
          `<script${N}>${INDENT_CLAMP_SRC}</script>\n` +
          `<script${N}>${CONVERT_MD_SRC}</script>\n` +
          `<script${N}>${BLOCK_CATALOG_SRC}</script>\n` +
          `<script${N}>${FIND_MD_SRC}</script>\n` +
          `<script${N}>${MD_PANE_SRC}</script>\n` +
          `<script${N}>${CODE_EDIT_SRC}</script>\n` +
          `<script${N}>${FRONT_MATTER_EDIT_SRC}</script>\n` +
          (updateCheck && configDir ? `<script${N}>${UPDATE_NOTICE_SRC}</script>\n` : '') +
          `<script${N}>${RENUMBER_SRC}</script>\n` +
          `<script${N}>${SECTION_COPY_SRC}</script>\n` +
          `<script${N}>${PATCHMAP_SRC}</script>\n` +
          `<script${N}>${RENDER_DELTA_SRC}</script>\n` +
          `<script${N}>${SELECTION_SRC}</script>\n` +
          `<script${N}>${BLOCK_UNITS_SRC}</script>\n` +
          `<script${N}>${CELL_RANGE_SRC}</script>\n` +
          `<script${N}>${ICONS_SRC}</script>\n` +
          `<script${N}>${TOOLBAR_MODEL_SRC}</script>\n` +
          `<script${N}>${ASSET_SRC}</script>\n` +
          `<script${N}>${TURNDOWN_SRC}</script>\n` +
          `<script${N}>${PASTE_MD_SRC}</script>\n` +
          waveModuleTag('wave-codec.js', WAVE_CODEC_SRC, nonce) +
          waveModuleTag('wave-overflow.js', WAVE_OVERFLOW_SRC, nonce) +
          waveModuleTag('wave-geometry.js', WAVE_GEOMETRY_SRC, nonce) +
          waveModuleTag('wave-canvas.js', WAVE_CANVAS_SRC, nonce) +
          waveModuleTag('wave-store.js', WAVE_STORE_SRC, nonce) +
          waveModuleTag('wave-draw.js', WAVE_DRAW_SRC, nonce) +
          waveModuleTag('wave-panels.js', WAVE_PANELS_SRC, nonce) +
          `<script${N}>${WAVE_UI_SRC}</script>\n` +
          `<script${N}>${REVIEW_PLACE_SRC}</script>\n` +
          `<script${N}>${REVIEW_UI_SRC}</script>\n` +
          PAGE_PARTS.map((part) => `<script${N}>${part.src}</script>\n`).join('') +
          `<script${N}>${clientJs}</script>\n`;
        // Splice at the LAST "</body>" — the document's real closing tag.
        // The first occurrence can sit inside an inlined diagram bundle's JS
        // string literal (mermaid's DOMPurify source contains "</body>");
        // String.replace would inject __ED__ mid-bundle and break every
        // script on the page. Also avoids replace()'s "$" substitution rules.
        // v3.22.1: the theme and the nonces go onto the rendered page BEFORE the
        // splice, so nonceOwnScripts() never reads the injected sources.
        let page = configDir ? withStoredTheme(html, settings.readTheme(configDir)) : html;
        page = nonceOwnScripts(page, nonce);
        const bodyAt = page.lastIndexOf('</body>');
        const out = bodyAt !== -1
          ? page.slice(0, bodyAt) + inject + page.slice(bodyAt)
          : page + inject;
        // `started` no longer flips here — see registerAliveConnection()'s
        // comment. This request only proves the HTML was served, not that a
        // live tab is behind it (this same GET is also what a plain HTTP
        // client, e.g. curl or this file's own test helpers, sends).
        // no-store: the page embeds a snapshot of the client runtime AND the
        // file's lines/mtime — a cached copy is stale code + a guaranteed
        // mtime conflict after any external edit.
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'content-security-policy': editPageCsp(nonce),
          'referrer-policy': 'no-referrer',
        });
        return res.end(out);
      }

      if (req.method === 'GET' && url.pathname.indexOf('/api/lib/') === 0) {
        const lib = diagramLibBody(url.pathname.slice('/api/lib/'.length));
        if (!lib) return send(res, 404, { error: 'unknown library' });
        res.writeHead(200, { 'content-type': lib.type, 'cache-control': 'no-store' });
        return res.end(lib.body);
      }

      if (req.method === 'POST' && url.pathname === '/api/render') {
        const { fileId, content, base } = await readJson(req);
        const file = absFiles[fileId];
        if (!file) return send(res, 404, { error: 'unknown file' });
        const { parts, blocks, drawioRefs, toc } = await renderEdit(content, file, true);
        // Refs only — NOT any client's baseline. See trackDrawioRefs()'s own
        // comment: the client has not yet decided whether it can apply this.
        trackDrawioRefs(fileId, drawioRefs);
        // `toc`: the live outline (the sidebar's TOC list and search sections).
        // v3.30.0: `render` numbers this answer; with a `base` the server still
        // keeps, the answer is { render, base, delta } instead of the three.
        return send(res, 200, renderAnswer(fileId, base, { parts, blocks, toc }));
      }

      // v3.17.0 (D11, R31): the stateless Graphviz preview for the diagram
      // panel. Deliberately NOT /api/render: that route re-reads the document
      // and records its draw.io references for the staleness heartbeat; a
      // preview of an unsaved dot source must touch neither.
      if (req.method === 'POST' && url.pathname === '/api/preview') {
        const body = await readJson(req, 1024 * 1024);
        const fileId = body ? body.fileId : undefined;
        if (!Number.isInteger(fileId) || fileId < 0 || fileId >= absFiles.length) {
          return send(res, 400, { error: 'fileId must be an index into the open file list' });
        }
        if (body.lang !== 'dot') return send(res, 400, { error: 'lang must be dot' });
        if (typeof body.source !== 'string') return send(res, 400, { error: 'source must be a string' });
        try {
          return send(res, 200, { svg: await dotPreview.render(body.source) });
        } catch (e) {
          // A dead worker is the server's fault, not the source's: 500, and
          // the next request starts a new one.
          if (e && e.crashed === true) return send(res, 500, { error: 'graphviz worker failed' });
          const first = String((e && e.message) || e).split('\n')[0];
          return send(res, 422, { error: first });
        }
      }

      // v3.26.0: 匯出. Renders the text the page posts (what is on screen,
      // saved or not; nothing is saved) to PDF or single-file HTML beside the
      // document, or in the temporary folder with `temp: true` (the error
      // card's 改存到暫存資料夾). The render and the print run in a child
      // process (lib/editor/export.js), never on this event loop. Answers
      // 200 { id, name, path, temp } (id is what /api/export-open takes), or
      // an error code the page turns into its card: 503 no-browser, 409 busy
      // (the file is open elsewhere), 403 unwritable, 500 failed.
      if (req.method === 'POST' && url.pathname === '/api/export') {
        const body = await readJson(req);
        const fileId = body ? body.fileId : undefined;
        if (!Number.isInteger(fileId) || fileId < 0 || fileId >= absFiles.length) {
          return send(res, 400, { error: 'fileId must be an index into the open file list' });
        }
        if (body.format !== 'pdf' && body.format !== 'html') return send(res, 400, { error: 'format must be pdf or html' });
        if (typeof body.text !== 'string') return send(res, 400, { error: 'text must be a string' });
        const target = exporter.exportTarget(absFiles[fileId], body.format, {
          temp: body.temp === true, tempRoot: exportHooks.tempRoot,
        });
        try {
          const written = await exporter.runExport({
            docPath: absFiles[fileId], text: body.text, format: body.format, target, hooks: exportHooks,
          });
          exportSeq += 1;
          const id = 'x' + exportSeq;
          exported.set(id, written);
          return send(res, 200, { id, name: target.name, path: written, temp: target.temp });
        } catch (e) {
          const code = e && e.exportCode;
          const status = code === 'no-browser' ? 503 : code === 'busy' ? 409 : code === 'unwritable' ? 403 : 500;
          return send(res, status, { error: code || 'failed', name: target.name, message: String((e && e.message) || e) });
        }
      }

      // v3.54.0: review comments (./review-file.js). `do`: view, import, act, plan, export.
      if (req.method === 'POST' && url.pathname === '/api/review') {
        const body = await readJson(req);
        const docPath = body && Number.isInteger(body.fileId) ? absFiles[body.fileId] : undefined;
        if (!docPath) return send(res, 400, { error: 'fileId must be an index into the open file list' });
        const target = exporter.exportTarget(docPath, 'html', { tail: '（審閱版）' });
        const name = path.basename(reviewFile.fileOf(docPath));
        try {
          return send(res, 200, await reviewFile.answer({
            docPath, body,
            write: (file, bytes) => writeDocument(file, bytes, { inPlace: isWslUncPath(file) && fs.existsSync(file) }),
            runExport: async (finish) => {
              const written = await exporter.runExport({ docPath, text: body.text, format: 'html', target, finish, hooks: exportHooks });
              exportSeq += 1;
              exported.set('x' + exportSeq, written);
              return { id: 'x' + exportSeq, name: target.name };
            },
          }));
        } catch (e) {
          const code = (e && (e.error || e.exportCode)) || 'failed';
          const status = (e && e.status) || (code === 'busy' ? 409 : code === 'unwritable' ? 403 : 500);
          return send(res, status, { error: code, name, message: String((e && e.message) || e) });
        }
      }

      // v3.26.0: the success notice's 開啟 / 開啟資料夾. Only a file this
      // server exported (by the id /api/export answered), never a path the
      // page names.
      if (req.method === 'POST' && url.pathname === '/api/export-open') {
        const body = await readJson(req, 1024);
        const file = body && typeof body.id === 'string' ? exported.get(body.id) : undefined;
        if (!file) return send(res, 404, { error: 'unknown export' });
        if (body.what !== 'file' && body.what !== 'folder') return send(res, 400, { error: 'what must be file or folder' });
        if (!fs.existsSync(file)) return send(res, 410, { error: 'gone' });
        if (body.what === 'file') (exportHooks.openFile || opener.openViewer)(file);
        else (exportHooks.reveal || opener.revealInFolder)(file);
        return send(res, 200, { ok: true });
      }

      // v3.21.1: the theme toggle's choice, remembered across sessions and
      // ports (lib/editor/settings.js). 404 without a configDir: that page
      // keeps its choice in localStorage and never posts here.
      // v3.33.0: the 「有新版本」 state the page changed (a check's result, ×,
      // 這一版不再提醒, the switch). Only the known fields, each of its type.
      if (req.method === 'POST' && url.pathname === '/api/update') {
        if (!configDir || !updateCheck) return send(res, 404, { error: 'no update check' });
        const body = await readJson(req, 4096);
        return send(res, 200, { state: settings.writeUpdate(configDir, updateNotice.cleanPatch(body)) });
      }

      // v3.36.0: the in-place update (lib/editor/update-install.js). Every route
      // is 404 on a page that cannot install (npm, tests, a switched-off zip).
      if (req.method === 'POST' && url.pathname.startsWith('/api/update/')) {
        if (!installer) return send(res, 404, { error: 'no in-place update' });
        const rb = (await readJson(req, 64 * 1024)) || {};
        const what = url.pathname.slice('/api/update/'.length);
        if (what === 'status') return send(res, 200, { progress: installer.status() });
        if (what === 'cancel') { installer.cancel(); return send(res, 200, { ok: true }); }
        if (what === 'clear') { installer.clear(); return send(res, 200, { progress: installer.status() }); }
        // Batch 2: a round's steps, asked by the coordinating server (a peer,
        // with this server's cookie) or by this server's own pages.
        if (what === 'prepare') return send(res, 200, roundPrepare(String(rb.id || ''), String(rb.version || '')));
        if (what === 'prepared') {
          if (!updateRound || updateRound.id !== rb.id || !Number.isInteger(rb.fileId)) return send(res, 409, { error: 'no round' });
          updateRound.report(rb.fileId, ['ready', 'declined', 'blocked'].includes(rb.state) ? rb.state : 'blocked', rb.resume);
          return send(res, 200, { ok: true });
        }
        if (what === 'round') return send(res, 200, roundView(rb.id));
        if (what === 'abort') return send(res, 200, roundAbort(rb.id));
        if (what === 'shutdown') {
          send(res, 200, { ok: true });
          setTimeout(() => shutdownOnce(server, 'update'), 150);
          return undefined;
        }
        if (updateCheck.install !== 'install') return send(res, 409, { error: 'install-off' });
        if (what === 'start') { installer.start(); return send(res, 200, { ok: true }); }
        if (what === 'apply') {
          const p = installer.status();
          if (!p || p.phase !== 'ready') return send(res, 409, { error: 'not-ready' });
          if (updateRound) return send(res, 409, { error: 'busy-round' });
          const id = crypto.randomBytes(8).toString('hex');
          const out = await coordinate({
            id, version: p.version,
            self: {
              info: { pid: process.pid, port, token: sessionToken, files: absFiles },
              prepare: roundPrepare, round: roundView, abort: roundAbort,
            },
            peers: installer.peers(),
            remote: (peer) => (updateHooks.remote ? updateHooks.remote(peer) : httpPeer(peer, httpRequest)),
            ...(updateHooks.roundTimeoutMs ? { timeoutMs: updateHooks.roundTimeoutMs } : {}),
          });
          if (!out.ok) return send(res, 409, { error: out.error, files: out.files });
          const plan = installer.writePlan(id,
            out.notes.map((n) => installer.writeResume(n.pid, { port: n.port, token: n.token, files: n.files, resume: n.resume })));
          await Promise.all(out.peers.map((x) => Promise.resolve(x.side.shutdown(id)).catch(() => {})));
          installer.applyWithPlan(plan);
          send(res, 200, { ok: true });
          // The launcher waits for this process to end before it swaps.
          setTimeout(() => shutdownOnce(server, 'update'), 150);
          return undefined;
        }
        return send(res, 404, { error: 'not found' });
      }

      // v3.36.0 batch 2: a page started again after an update found its place;
      // lib/editor/cli.js stops waiting to open a new tab for it.
      if (req.method === 'POST' && url.pathname === '/api/resume-ack') {
        await readJson(req, 1024);
        server.emit('md2doc-resume-ack');
        return send(res, 200, { ok: true });
      }

      if (req.method === 'POST' && url.pathname === '/api/theme') {
        if (!configDir) return send(res, 404, { error: 'no settings folder' });
        const body = await readJson(req, 1024);
        const theme = body ? body.theme : undefined;
        if (settings.THEMES.indexOf(theme) === -1) return send(res, 400, { error: 'theme must be light or dark' });
        settings.writeTheme(configDir, theme);
        return send(res, 200, { theme });
      }

      if (req.method === 'POST' && draftStore.ROUTES.includes(url.pathname)) {
        return await draftStore.handleDraftRequest(req, res, url.pathname, { store: drafts, absFiles, readJson, send,
          baseHashOf: (id, mtime) => (baselineHashes.has(id) ? baselineHashes.get(id).get(mtime) : undefined) });
      }

      if (req.method === 'POST' && url.pathname === '/api/save') {
        const { fileId, content, baseMtimeMs } = await readJson(req);
        const file = absFiles[fileId];
        if (!file) return send(res, 404, { error: 'unknown file' });
        // baseMtimeMs is REQUIRED, not optional: skipping the compare when
        // it's missing would let a stale editor tab silently clobber a
        // newer on-disk edit (the whole point of the mtime guard).
        if (baseMtimeMs === undefined || baseMtimeMs === null) {
          return send(res, 400, { error: 'baseMtimeMs is required' });
        }
        if (typeof content !== 'string') return send(res, 400, { error: 'content must be a string' });
        // v3.22.1: never overwrite a file that is not UTF-8 (see isUtf8Bytes):
        // the page could only hold a lossy decode of it. GET /edit/:id
        // already refuses to open one; this catches a file that became one
        // after the page opened it.
        const onDisk = fs.readFileSync(file);
        if (!isUtf8Bytes(onDisk)) {
          return send(res, 422, { error: 'not-utf8', message: NOT_UTF8_MESSAGE });
        }
        const cur = fs.statSync(file).mtimeMs;
        if (cur !== baseMtimeMs) {
          return send(res, 409, { error: 'mtime-conflict', mtimeMs: cur });
        }
        // v3.22.0: the same mtime, but are they the same bytes? (See
        // baselineHashes.) A baseline this server never handed out (none is,
        // today) keeps the mtime-only rule.
        const known = baselineHashes.has(fileId) ? baselineHashes.get(fileId).get(baseMtimeMs) : undefined;
        if (known !== undefined && contentHash(onDisk) !== known) {
          return send(res, 409, { error: 'mtime-conflict', mtimeMs: cur });
        }
        const bytes = bytesLike(onDisk, content);
        try {
          writeDocument(file, bytes, { inPlace: isWslUncPath(file) });
        } catch (e) {
          if (e && e.code === 'EREADONLY') return send(res, 403, { error: 'read-only', message: READ_ONLY_MESSAGE });
          throw e;
        }
        const savedMtime = fs.statSync(file).mtimeMs;
        rememberBaseline(fileId, savedMtime, bytes);
        return send(res, 200, { mtimeMs: savedMtime });
      }

      // v3.22.1 (batch 1, #i20 20B): convert a Big5 file to UTF-8. Only when
      // the bytes on disk are still not UTF-8 and read cleanly as Big5
      // (decodeBig5); the original is first copied byte for byte to
      // `<file>.bak` (`.bak2`, `.bak3`, … when taken, created with 'wx'),
      // then the UTF-8 text is written through writeDocument() (so a
      // read-only file is refused the same way a save is). Nothing is
      // written unless this route is called.
      if (req.method === 'POST' && url.pathname === '/api/convert-utf8') {
        const body = await readJson(req, 1024);
        const fileId = body ? body.fileId : undefined;
        if (!Number.isInteger(fileId) || fileId < 0 || fileId >= absFiles.length) {
          return send(res, 400, { error: 'fileId must be an index into the open file list' });
        }
        const file = absFiles[fileId];
        const bytes = fs.readFileSync(file);
        if (isUtf8Bytes(bytes)) return send(res, 409, { error: 'already-utf8' });
        const text = decodeBig5(bytes);
        if (text === null) return send(res, 422, { error: 'not-big5', message: NOT_UTF8_MESSAGE });
        let target = file;
        try { target = fs.realpathSync(file); } catch (e) { /* keep the path */ }
        try {
          const st = fs.statSync(target);
          if (isReadOnly(st, target)) return send(res, 403, { error: 'read-only', message: READ_ONLY_MESSAGE });
        } catch (e) { /* writeDocument reports it */ }
        let bak = null;
        for (let n = 1; n < 100 && bak === null; n++) {
          const cand = target + '.bak' + (n === 1 ? '' : String(n));
          let fd;
          try { fd = fs.openSync(cand, 'wx'); } catch (e) { if (e && e.code === 'EEXIST') continue; throw e; }
          try {
            let off = 0;
            while (off < bytes.length) off += fs.writeSync(fd, bytes, off, bytes.length - off);
            fsyncBestEffort(fd);
          } finally { fs.closeSync(fd); }
          bak = cand;
        }
        if (bak === null) return send(res, 409, { error: 'no free .bak name' });
        try {
          writeDocument(file, Buffer.from(text, 'utf8'), { inPlace: isWslUncPath(file) });
        } catch (e) {
          if (e && e.code === 'EREADONLY') return send(res, 403, { error: 'read-only', message: READ_ONLY_MESSAGE });
          throw e;
        }
        return send(res, 200, { bak: path.basename(bak) });
      }

      // v3.22.1 (batch 1, #i20): 「關閉」 on the not-UTF-8 page. Ends the
      // session when no tab of it is open (no /api/alive stream: that page
      // never opens one), so a second document's tab is never cut off.
      if (req.method === 'POST' && url.pathname === '/api/close-session') {
        await readJson(req, 1024).catch(() => null);
        const ending = aliveConnections.size === 0;
        send(res, 200, { closing: ending });
        if (ending) setImmediate(() => shutdownOnce(server, 'closed'));
        return;
      }

      // v3.22.1 (batch 1): "keep my version" after a 409. Writes the page's
      // text to `<name>.conflict-<YYYYMMDD-HHMM>.md` beside the document and
      // never touches the document itself (writeConflictCopy). Behind the
      // token and the content-type gate like every other write. The page's
      // control for it is not drawn yet (it waits for the owner's preview).
      if (req.method === 'POST' && url.pathname === '/api/save-conflict') {
        const body = await readJson(req);
        const fileId = body ? body.fileId : undefined;
        if (!Number.isInteger(fileId) || fileId < 0 || fileId >= absFiles.length) {
          return send(res, 400, { error: 'fileId must be an index into the open file list' });
        }
        if (typeof body.content !== 'string') return send(res, 400, { error: 'content must be a string' });
        let onDisk = Buffer.alloc(0);
        try { onDisk = fs.readFileSync(absFiles[fileId]); } catch (e) { /* the document is gone: no mark to copy */ }
        const name = writeConflictCopy(absFiles[fileId], bytesLike(onDisk, body.content));
        return send(res, 200, { name });
      }

      // v3.1.0 追加 3: the image-drop / image-paste asset endpoint. Writes ONE
      // raster image next to the document under `assets/` and answers with the
      // relative markdown path the client then inserts as source.
      //
      // Six guards, none of them optional:
      //   0. '/api/asset' is in STATE_CHANGING_POST_PATHS above (the CSRF
      //      content-type gate). Without it this is a world-writable file
      //      drop for any page in the user's browser.
      //   1. fileId is type-checked. `/api/save`'s `!file` guard alone lets
      //      `fileId: "length"` through (absFiles.length is a number, so the
      //      lookup succeeds); Number.isInteger + a range check does not.
      //   2. An explicit 8 MB readJson limit, not the 50 MB default.
      //   3. The extension comes ONLY from the MIME whitelist (extFor); a
      //      caller-supplied 'x.html' can never become the name on disk.
      //   4. assets/ is created here — nothing else in this server creates
      //      directories, so the first drop would otherwise be a guaranteed
      //      ENOENT 500.
      //   5. The string-level isWithin() check is followed by a realpath
      //      re-check (a literal comparison cannot see a symlinked assets/,
      //      and writeFileSync FOLLOWS symlinks), and the file itself is
      //      opened 'wx' — which refuses to follow an existing symlink AND
      //      closes uniqueName()'s check-then-write TOCTOU window.
      if (req.method === 'POST' && url.pathname === '/api/asset') {
        const body = await readJson(req, 8 * 1024 * 1024);
        const fileId = body ? body.fileId : undefined;
        if (!Number.isInteger(fileId) || fileId < 0 || fileId >= absFiles.length) {
          return send(res, 400, { error: 'fileId must be an index into the open file list' });
        }
        const file = absFiles[fileId];
        const b64 = typeof body.data === 'string' ? body.data : '';
        const buf = Buffer.from(b64, 'base64');
        if (buf.length === 0) return send(res, 400, { error: 'empty image payload' });

        // v3.4.1: two gates, not one widened whitelist.
        //
        // The raster gate is `extFor(body.mime)` and it is unchanged --
        // `image/svg+xml` stays out for the reason asset.js documents (an SVG
        // can carry <script>, and a MIME string is attacker-controlled).
        //
        // The drawio gate below exists because that first gate CANNOT answer
        // for .drawio at all: browsers report `file.type === ''` for it, so
        // v3.4.0 shipped a renderer that embeds `.drawio`/`.xml` and an insert
        // path that answered every such upload with 'unsupported image type'.
        //
        // Its rule is the half that makes it safe: the EXTENSION picks the
        // candidate and the CONTENT decides whether anything is written. The
        // extension is matched against two literals and the stored value is
        // taken from this table rather than from the name, so no casing,
        // Unicode lookalike or double-extension in an attacker-supplied
        // filename can become the extension on disk. A payload renamed to
        // .xml is refused unless drawio's own parser recognises a root it
        // writes (<mxfile> or <mxGraphModel>). A Visio .vsdx passes the same
        // way: its own reader must find Visio pages in it.
        const DRAWIO_EXT = { '.drawio': '.drawio', '.xml': '.xml', '.vsdx': '.vsdx' };
        let ext = assetLib.extFor(body.mime);
        if (!ext) {
          const rawName = String(body.name === null || body.name === undefined ? '' : body.name);
          const m = /\.(drawio|xml|vsdx)$/i.exec(rawName);
          const candidate = m ? DRAWIO_EXT['.' + m[1].toLowerCase()] : null;
          if (!candidate) return send(res, 400, { error: 'unsupported image type' });
          // `buf` is what lands on disk, so `buf` is what gets checked --
          // never a re-decode of `body.data`, which could differ.
          if (candidate === '.vsdx') {
            try { vsdxLib.pagesOf(vsdxLib.readZip(buf)); } catch (e) {
              return send(res, 400, { error: 'refused: this Visio file cannot be used: ' + e.message });
            }
          } else if (!drawioLib.isDrawioXml(buf.toString('utf8'))) {
            return send(res, 400, {
              error: 'refused: this file is not a draw.io diagram (no <mxfile> or <mxGraphModel> root)',
            });
          }
          ext = candidate;
        }

        const baseDir = path.dirname(file);
        // v3.43.0: the picked file already lies under the document's folder:
        // reference it, write nothing (find-asset.js). `fresh` is the page's
        // own new diagram, which must never share an older untouched one.
        // What a document now references is no longer this process's to take
        // back, so it leaves `writtenAssets` (DELETE below).
        if (body.fresh !== true) {
          const same = findSameFile(baseDir, buf, body.name, ext);
          if (same) {
            try { writtenAssets.delete(fs.realpathSync(path.join(baseDir, same))); } catch (e) { /* gone again */ }
            return send(res, 200, { name: path.posix.basename(same), path: same, reused: true });
          }
        }
        const assetsDir = path.join(baseDir, 'assets');
        fs.mkdirSync(assetsDir, { recursive: true });
        let existing;
        try { existing = fs.readdirSync(assetsDir); } catch (e) { existing = []; }

        // Ruling 10: the candidate is composed as a FULL filename before
        // uniqueName sees it. `existing` is a raw readdir listing whose
        // entries carry extensions, so a bare stem could never match one —
        // a second same-named image would sail past collision detection and
        // then hit the 'wx' flag as a hard EEXIST instead of becoming -2.
        //
        // The comparison is CASE-FOLDED, because the write below is not.
        // macOS and Windows are both supported targets (it is why
        // sanitizeName defends '\\' and ':'), and their filesystems are
        // case-insensitive: `existing.indexOf('Shot.png')` misses an on-disk
        // `shot.png`, so no '-2' is generated, open(..., 'wx') returns EEXIST
        // and the user gets a generic 「圖片上傳失敗」 that repeats identically
        // on every retry. asset.js is reviewed and unchanged — the numbering
        // is still entirely its own; only the SPACE the question is asked in
        // moves. The user's original stem casing is then restored, so a
        // dropped `Shot.png` is still written as `Shot.png`.
        const stem = assetLib.sanitizeName(body.name);
        const desiredLower = (stem + ext).toLowerCase();
        const pickedLower = assetLib.uniqueName(
          desiredLower, existing.map((e) => String(e).toLowerCase()));
        let name;
        if (pickedLower === desiredLower) {
          name = stem + ext;
        } else {
          // uniqueName only ever inserts '-<n>' immediately before the
          // extension, so that suffix is what is lifted back across. Matched
          // rather than sliced by length: toLowerCase() is not guaranteed to
          // preserve length for every code point.
          const m = /(-\d+)$/.exec(pickedLower.slice(0, pickedLower.length - ext.length));
          name = stem + (m ? m[1] : '') + ext;
        }
        const target = path.join(assetsDir, name);
        if (!assetLib.isWithin(toPosixPath(assetsDir), toPosixPath(target))) {
          return send(res, 400, { error: 'refused: asset path escapes the assets directory' });
        }
        // Second boundary, against the filesystem rather than the string: a
        // pre-existing `assets` SYMLINK pointing anywhere at all passes the
        // check above unchanged, because that check only ever saw text.
        let realBase, realAssets;
        try {
          realBase = fs.realpathSync(baseDir);
          realAssets = fs.realpathSync(assetsDir);
        } catch (e) {
          return send(res, 500, { error: 'cannot resolve the assets directory' });
        }
        if (!assetLib.isWithin(toPosixPath(realBase), toPosixPath(realAssets))) {
          return send(res, 400, { error: 'refused: assets directory escapes the document directory' });
        }
        try {
          fs.writeFileSync(path.join(realAssets, name), buf, { flag: 'wx' });
        } catch (e) {
          if (e && e.code === 'EEXIST') {
            return send(res, 409, { error: 'asset already exists: ' + name });
          }
          throw e;
        }
        writtenAssets.add(path.join(realAssets, name));
        return send(res, 200, { name, path: assetLib.relPath(name) });
      }

      // v3.17.3 A4: takes back an upload the page made and then could not use
      // (a replace refused while its file was still on the way). Only a file
      // this server instance wrote through POST /api/asset can go: the path is
      // looked up in `writtenAssets`, never trusted. Anything else, a file that
      // exists included, is 404 and untouched. `fileId` (optional) names the
      // document the path is relative to; without it every open document's
      // directory is tried.
      if (req.method === 'DELETE' && url.pathname === '/api/asset') {
        const rel = url.searchParams.get('path');
        const fidRaw = url.searchParams.get('fileId');
        const fid = fidRaw === null ? null : Number(fidRaw);
        if (typeof rel !== 'string' || rel === '' || rel.indexOf('\0') !== -1 ||
            (fid !== null && (!Number.isInteger(fid) || fid < 0 || fid >= absFiles.length))) {
          return send(res, 404, { error: 'not an uploaded asset' });
        }
        const candidates = fid === null ? absFiles : [absFiles[fid]];
        for (const file of candidates) {
          let target;
          try {
            const dir = fs.realpathSync(path.dirname(file));
            const abs = path.resolve(dir, rel);
            target = path.join(fs.realpathSync(path.dirname(abs)), path.basename(abs));
          } catch (e) { continue; }
          if (!writtenAssets.has(target)) continue;
          try { fs.unlinkSync(target); } catch (e) {
            if (e && e.code === 'ENOENT') { writtenAssets.delete(target); continue; }
            throw e;
          }
          writtenAssets.delete(target);
          res.writeHead(204);
          return res.end();
        }
        return send(res, 404, { error: 'not an uploaded asset' });
      }

      // v3.6.0: the liveness stream. A GET (EventSource cannot send any other
      // method), held open for as long as the tab exists. fileId/clientId are
      // read here purely so a future diagnostic has them to hand — see
      // registerAliveConnection()'s own comment for why nothing about
      // whether the session stays alive depends on either one being
      // well-formed; the response object's own identity is the only thing
      // the closing decision is keyed on, deliberately, the same way
      // drawioClients above is keyed on a validated pair while THIS map does
      // not need one at all.
      if (req.method === 'GET' && url.pathname === '/api/alive') {
        const aliveFileId = Number(url.searchParams.get('fileId'));
        const aliveClientId = url.searchParams.get('clientId');
        registerAliveConnection(server, res, aliveFileId, aliveClientId);
        return; // response intentionally stays open — nothing more to send
      }

      if (req.method === 'POST' && url.pathname === '/api/ping') {
        // v3.4.0 batch2 Task 6: fileId / drawioClientId / drawioAck are NEW,
        // all optional, on the body this heartbeat already sent every 10s
        // (old clients / the existing test in test/editor-server.test.js send
        // `{}` — that still resolves to "no tracked state", the same
        // zero-cost 204 as before). A body that fails to parse degrades the
        // same way: no staleness check, plain 204 — a malformed ping body
        // must never be the thing that breaks the drawio-staleness contract.
        // v3.6.0: this route no longer has any bearing on whether the
        // session stays alive — see GET /api/alive above for that. It is
        // kept exactly as it was for the ONE job it still does: the drawio
        // staleness heartbeat below.
        //
        // Fix round 1 (review F8): an explicit 8 KB readJson limit, not the
        // 50 MB default — the same precedent /api/save set for its own body,
        // for the same reason. This body is always three short scalars, and
        // this is the ONE route that fires unconditionally every 10 seconds
        // from every open tab; it has no business also being the most
        // permissive one in the server.
        let fileId, drawioClientId, drawioAck;
        try {
          const body = await readJson(req, 8 * 1024);
          if (body) {
            fileId = body.fileId;
            drawioClientId = body.drawioClientId;
            drawioAck = body.drawioAck;
          }
        } catch (e) {
          fileId = undefined; drawioClientId = undefined; drawioAck = undefined;
        }
        // v3.10.0: the client compares this with its own baseline to notice an
        // edit made outside the browser. A header, not a body: the bare 204
        // ("nothing stale") is part of the drawio contract and stays bodiless.
        const pingFile = (typeof fileId === 'number') ? absFiles[fileId] : undefined;
        // Async on purpose: this route fires every 10s from every open tab, and
        // the drawio fast path below is pinned to ZERO fs.statSync calls for a
        // document with no drawio references (test/editor-server.test.js (a)).
        if (pingFile) {
          try { res.setHeader('X-Md2doc-Mtime', String((await fs.promises.stat(pingFile)).mtimeMs)); } catch (e) { /* file gone: no header */ }
        }
        // Ack FIRST, then re-check: a client that has just confirmed it
        // applied version N must get a 204 on this same beat unless the file
        // has moved on past N since.
        touchDrawioClient(fileId, drawioClientId);
        ackDrawioApplied(fileId, drawioClientId, drawioAck);
        const staleToken = checkDrawioStale(fileId, drawioClientId);
        if (staleToken) {
          return send(res, 200, { stale: true, token: staleToken });
        }
        res.writeHead(204);
        return res.end();
      }

      return send(res, 404, { error: 'not found' });
    } catch (e) {
      return send(res, 500, { error: String((e && e.message) || e) });
    }
  });

  // EADDRINUSE (or any other listen-time error, e.g. a pinned --port that's
  // already taken) previously fired as an uncaught 'error' event on `server`
  // with nothing listening, since a plain `server.listen(..., resolve)`
  // Promise never rejects — it only ever resolves on the 'listening' event.
  // That crashed the whole process, bypassing bin's `.catch`. Listen for
  // 'error' too and reject the promise so the caller gets a normal rejection.
  await new Promise((resolve, reject) => {
    function onError(err) {
      server.removeListener('listening', onListening);
      reject(err);
    }
    function onListening() {
      server.removeListener('error', onError);
      resolve();
    }
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(listenPort, '127.0.0.1');
  });
  const port = server.address().port;
  sessionCookies.set(port, `md2doc-${port}=${sessionToken}`);
  server.on('close', () => sessionCookies.delete(port));

  // F13: counts from listen (this point), not from process start — listen
  // is the moment a client could first reach the server, and that is the
  // deadline this timer is measuring against. Unref'd like shutdownGraceTimer,
  // and for the same reason: the listening socket (or, once one exists, an
  // open /api/alive connection) is what should keep the process alive, not
  // this timer. A timer that held a ref would keep the process up on its own
  // even if the socket already went away, which is backwards for a clock
  // whose only job is to give up and exit.
  neverOpenedTimer = setTimeout(() => {
    // The guard against closing a session that has already been opened —
    // this timer is armed once, at listen time, and left to run; it is not
    // cancelled by GET /api/alive registering a connection. Whether a live
    // connection was ever established by the time the deadline arrives is
    // decided here, by reading `started` fresh at fire time (registerAliveConnection()
    // is the only place that sets it — see its own comment). Proven
    // load-bearing by mutation: with this line removed, an actively-connected
    // session still gets closed the moment this deadline passes (see
    // test/cli-edit.test.js's "must survive the never-opened grace deadline"
    // case).
    if (started) return;
    shutdownOnce(server, 'never-opened');
  }, neverOpenedGraceMs);
  if (neverOpenedTimer.unref) neverOpenedTimer.unref();

  server.on('close', () => { dotPreview.close(); bakeBrowser.close(); if (drafts) drafts.close(); });
  if (installer) {
    installer.registerSession(absFiles, port, sessionToken);
    server.on('close', () => installer.unregisterSession());
  }
  // setImmediate: the caller prints and opens the URL first; the render's
  // synchronous part (marked, highlighting) runs after that.
  if (prerender) {
    prerendersStarted = new Promise((resolve) => setImmediate(() => {
      absFiles.forEach((_, fileId) => startPrerender(fileId));
      resolve(Promise.all(Array.from(prerenders.values(), (e) => e.promise.catch(() => {}))));
    }));
  }

  return {
    server,
    port,
    // The URL to launch: it carries the session token once (see
    // sessionToken); a browser trades it for the cookie on its first GET.
    urlFor(absPath) {
      const i = absFiles.indexOf(path.resolve(absPath));
      return i === -1 ? null : `http://127.0.0.1:${port}/edit/${i}?t=${sessionToken}`;
    },
    // The same page without the token: what the address bar shows after the
    // redirect. A client that is not a browser sends `cookie` with it.
    pageUrlFor(absPath) {
      const i = absFiles.indexOf(path.resolve(absPath));
      return i === -1 ? null : `http://127.0.0.1:${port}/edit/${i}`;
    },
    // `Cookie` header value for callers that are not a browser (tests, the
    // Windows smoke): the same cookie the redirect sets.
    cookie: `md2doc-${port}=${sessionToken}`,
    close() {
      if (neverOpenedTimer) clearTimeout(neverOpenedTimer);
      shutdownOnce(server, null);
    },
    // For the tests: settles once every prerender has, and how many were used.
    whenPrerendered: () => prerendersStarted || Promise.resolve(),
    prerenderStats: () => ({ served: prerendersServed }),
    renderDeltaStats: () => Object.assign({}, renderDeltaStats),
    // Settles once every background Mermaid bake started so far has landed.
    mermaidIdle: () => (mermaidMemo ? mermaidMemo.idle() : Promise.resolve()),
  };
}

module.exports = {
  createEditorServer, assertBlockRangesFit, writeDocument, writeConflictCopy, conflictCopyName,
  nonceOwnScripts, sessionCookieFor,
};
