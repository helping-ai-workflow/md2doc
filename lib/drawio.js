'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const vsdx = require('./vsdx.js');

// drawio (.drawio / .xml) 來源的判別與頁面解析。
//
// 這一支刻意不碰 marked、不碰瀏覽器 —— 判別與頁名是純字串處理，可以用純函式
// 測；真的需要 headless Chromium 的只有 bakeDrawioSvg()（見同檔下方）。
//
// 為什麼不用 XML parser：md2doc 不引進新的 runtime 依賴，而這裡要回答的問題
// （根元素是什麼、有哪些 <diagram name>）用受控的 regex 就夠。輸入是本機檔案
// 而不是網路內容，且判別失敗的後果是「當成普通圖片、原樣留著」——不是安全邊界。

// 開頭的 XML 宣告、DOCTYPE、註解、空白都要跳過，才看得到真正的根元素。
const LEADING_NOISE = /^(?:\s|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)*/;

// 根元素判別：兩處（isDrawioXml / pageNamesOf）共用同一顆函式，避免各自維護
// 一份「跳過前導雜訊」的 regex 而在 DOCTYPE / 自我封閉標籤上悄悄長歪。
//
// 標籤後面接的字元用 `[\s\/>]` 而不是 `[\s>]`：自我封閉的 `<mxfile/>` 或
// `<mxGraphModel/>`（沒有任何屬性、也沒有子節點）在真實檔案裡少見，但一旦
// 出現，`[\s>]` 會因為下一個字元是 `/` 而漏判成「不是 drawio」——用
// `foo(root, 'not a diagram')` 這種輸入實測會踩到。同時要擋掉
// `<mxfilex>` / `<mxGraphModelFoo>` 這種前綴相同、但其實是別的標籤的輸入，
// 所以字元類仍然是白名單而不是「以 mxfile 開頭就算」。
function rootKindOf(text) {
  const rest = String(text || '').replace(LEADING_NOISE, '');
  if (/^<mxfile[\s\/>]/.test(rest)) return 'mxfile';
  if (/^<mxGraphModel[\s\/>]/.test(rest)) return 'mxGraphModel';
  return null;
}

function isDrawioXml(text) {
  return rootKindOf(text) !== null;
}

function pageNamesOf(text) {
  const s = String(text || '');
  if (rootKindOf(s) !== 'mxfile') {
    // <mxGraphModel> 直接當一頁，沒有名字。
    return [''];
  }
  const names = [];
  const re = /<diagram\b([^>]*)>/g;
  let m;
  while ((m = re.exec(s)) !== null) {
    const nameAttr = /\bname\s*=\s*"([^"]*)"/.exec(m[1]);
    // Decoded: `A &amp; B` in the file is the tab `A & B`, in a `#A & B`
    // reference and on the sheet bar alike.
    names.push(nameAttr ? vsdx.decodeXmlEntities(nameAttr[1]) : '');
  }
  return names.length ? names : [''];
}

// Which page a `#fragment` names: { index, found }. The page's name first, then
// (Visio) its universal name, then its number counted from 1, so a page that
// is itself called "2" wins over the second page. The fragment is tried as
// written, then percent-decoded (`#Clock%20Tree`), then with its entities
// decoded; the raw form first, since a page may really be called "100%25".
// `names` holds strings, or { name, nameU } for a .vsdx.
//
// No such page: index 0 and found false, for the caller to report. An empty
// fragment asks for no page in particular.
function findPage(names, fragment) {
  const frag = String(fragment == null ? '' : fragment);
  if (!frag) return { index: 0, found: true };
  const forms = [frag];
  try { forms.push(decodeURIComponent(frag)); } catch (_) { /* a stray %: as written only */ }
  forms.push(vsdx.decodeXmlEntities(forms[forms.length - 1]));
  const pages = names.map((n) => (typeof n === 'string' ? { name: n, nameU: '' } : n));
  for (const key of ['name', 'nameU']) {
    for (const f of forms) {
      const i = pages.findIndex((p) => p[key] === f);
      if (i >= 0) return { index: i, found: true };
    }
  }
  if (/^\d+$/.test(frag)) {
    const n = Number(frag);
    if (n >= 1 && n <= names.length) return { index: n - 1, found: true };
  }
  return { index: 0, found: false };
}

// What to write after `#` to name each page: its name, or its number where the
// name is missing or belongs to an earlier page too (`02` where a page is itself
// called "2": findPage tries names first). Characters that would end
// or bend a Markdown `<...>` destination are percent-encoded (findPage decodes).
function pageRefsOf(names) {
  return names.map((n, i) => {
    const name = typeof n === 'string' ? n : n.name;
    const f = name && findPage(names, name);
    if (!f || !f.found || f.index !== i) {
      let ref = String(i + 1);
      while (findPage(names, ref).index !== i) ref = '0' + ref;
      return ref;
    }
    return /[<>\\\n\r\t]|^\s|\s$|&[#\w]+;/.test(name)
      ? name.replace(/[%<>\\\s&]/g, (c) => encodeURIComponent(c)) : name;
  });
}

function resolvePageIndex(names, fragment) {
  return findPage(names, fragment).index;
}

// v3.4.0 batch2 Task 6 fix round 1 (review F7) — the identity of a referenced
// `.drawio`/`.xml` file's bytes AS THIS PROCESS LAST SAW THEM.
//
// (mtimeMs, size) rather than mtimeMs alone: this project's own environment
// notes document a filesystem (WSL DrvFs over /mnt/c) that degrades and
// behaves oddly around timestamps, and coarse-granularity mtimes are also the
// norm on SMB shares — a rewrite landing inside the same tick as the recorded
// one compares equal and is never reported. Size costs nothing extra (the
// Stats object is already in hand) and closes that hole for every edit that
// changes the file's length.
//
// Returns null when the file cannot be stat'd at all. That deliberately
// collapses "deleted" and "unreadable" (EACCES, an editor's atomic-replace
// window) into one value: for staleness they are the same answer — "the bytes
// you baked are no longer the bytes on disk" — and the caller has no repair
// action that would differ between them. The cost is diagnostic only.
function drawioStampOf(absPath) {
  try {
    const st = fs.statSync(absPath);
    return String(st.mtimeMs) + '/' + String(st.size);
  } catch (e) {
    return null;
  }
}

const VIEWER_PATH = path.join(__dirname, '..', 'vendor', 'drawio', 'viewer-static.min.js');
const VSDX_IMPORT_PATH = path.join(__dirname, '..', 'vendor', 'drawio', 'vsdx-import.min.js');

// 每一頁烤成一份 SVG。
//
// 為什麼是 headless Chromium 而不是 Node 裡的某個函式庫：drawio 的版面
// 計算（自動換行、文字度量、stencil 形狀）依賴真正的瀏覽器排版引擎，
// 沒有等價的 Node 實作。md2doc 已經有 puppeteer（PDF 匯出在用），所以這
// 不是新依賴。
//
// 遠端路徑預設值在 viewer 載入之前就改寫掉。viewer 自己的寫法是
// `window.PROXY_URL = window.PROXY_URL || "https://viewer.diagrams.net/proxy"`
// 這種形式：先設好的值會勝出，但空字串不算（v3.41.0 量到它仍去要 MathJax），
// 所以真正擋住連線的是 openViewerPage() 的 setOfflineMode。
//
// 數字要講清楚，因為下面那份清單看起來很像「全部」：viewer 裡這種形狀的
// 遠端預設值共有 14 個（11 個指向 diagrams.net、3 個指向 github/gitlab），
// 下面只中和了靜態渲染路徑真的會讀到的 8 個，外加 2 個載入旗標。沒中和的
// 6 個（EXPORT_URL、VSS_CONVERT_URL、DRAWIO_LIGHTBOX_URL、DRAWIO_GITHUB_URL、
// DRAWIO_GITHUB_API_URL、DRAWIO_GITLAB_URL）屬於匯出／格式轉換／git 整合功能，
// GraphViewer.createViewerForElement() 這條路不會叫到它們。
//
// 所以「輸出離線可用」這個保證**不是**靠這份清單完整，而是靠 test/drawio.test.js
// 對產出斷言沒有任何遠端 URL。要加功能而動到 viewer 的其他能力時，先重新量，
// 不要假設這 8 個就是全部。
// v3.23.0 (perf): one viewer page per browser, not one per diagram.
//
// Opening a page and injecting the 4 MB viewer cost ~390 ms per diagram on
// the spec-sized document, against 5-37 ms to draw one; a 10-reference spec
// spent 8.7 s of a 12.3 s render here. The page is now opened once per
// browser and kept: each diagram is drawn into its own `.mxgraph` element,
// read back and removed, inside one synchronous page.evaluate(), so nothing
// of one diagram is left in the document when the next one is drawn (the
// viewer's ids are document-scoped: `mx-clip-…` probes getElementById, the
// image / symbol defs hash their content). Measured on test/fixtures' three
// .drawio files: every page's SVG is the same bytes drawn on a fresh page or
// as the 2nd..8th diagram of a reused one (test/drawio.test.js holds it).
//
// Bakes on one page run one after another (`chain`); a page that died (a
// renderer crash, a closed browser) is dropped and the next bake opens a new
// one. After VIEWER_PAGE_RECYCLE diagrams the page is replaced anyway, so a
// long-lived editor server never grows one page's heap without bound.
const VIEWER_PAGE_RECYCLE = 200;
// Two kinds of page per browser: 'viewer' draws an mxfile, 'vsdx' also carries
// draw.io's Visio importer. Apart, so importing a .vsdx leaves nothing behind
// for the next diagram drawn (and a document with no .vsdx never loads it).
const viewerPages = { viewer: new WeakMap(), vsdx: new WeakMap() };   // browser -> { page: Promise<Page>, uses, chain }
// Counters read by the tests (drawio.test.js, editor-server.test.js): how
// many viewer pages were opened and how many diagrams were drawn.
const counters = { viewerPageOpens: 0, bakes: 0 };

async function openViewerPage(browser, kind) {
  const page = await browser.newPage();
  // A crashed renderer leaves the page open but useless: remember it.
  page.on('error', () => { page.md2docCrashed = true; });
  try {
    await page.setContent('<!doctype html><html><body></body></html>');
    // The empty strings below do not hold: `'' || "https://…"` is the default,
    // so the viewer asked viewer.diagrams.net for its MathJax on every page
    // opened (measured, v3.40.1). Nothing a bake draws comes from the
    // network, so the page has none.
    await page.setOfflineMode(true);
    await page.evaluate(() => {
      // 全部指向 about:blank 之下的相對路徑：viewer 取不到就用內建的
      // 基本形狀，而不是去打網路。md2doc 的輸出必須離線可用。
      window.PROXY_URL = '';
      window.STYLE_PATH = '';
      window.SHAPES_PATH = '';
      window.STENCIL_PATH = '';
      window.DRAW_MATH_URL = '';
      window.GRAPH_IMAGE_PATH = '';
      window.mxImageBasePath = '';
      window.mxBasePath = '';
      window.mxLoadStylesheets = false;
      window.mxLoadResources = false;
    });
    await page.addScriptTag({ path: VIEWER_PATH });
    if (kind === 'vsdx') await page.addScriptTag({ path: VSDX_IMPORT_PATH });
    counters.viewerPageOpens++;
    return page;
  } catch (e) {
    page.close().catch(() => {});
    throw e;
  }
}

function viewerPageEntry(browser, kind) {
  const pages = viewerPages[kind];
  let entry = pages.get(browser);
  if (entry && entry.uses >= VIEWER_PAGE_RECYCLE) {
    dropViewerPage(browser, kind, entry);
    entry = null;
  }
  if (!entry) {
    entry = { page: openViewerPage(browser, kind), uses: 0, chain: Promise.resolve() };
    // A failed open must not stick: the next bake tries again.
    entry.page.catch(() => { if (pages.get(browser) === entry) pages.delete(browser); });
    pages.set(browser, entry);
  }
  return entry;
}

function dropViewerPage(browser, kind, entry) {
  if (viewerPages[kind].get(browser) === entry) viewerPages[kind].delete(browser);
  // Closed after the bakes already queued on it have run.
  entry.chain.then(() => entry.page).then((p) => p.close(), () => {}).catch(() => {});
}

// The viewer's <svg> says `width: 100%` and keeps the drawing's own size only as
// its min-width / min-height. With no size of its own it takes the whole column,
// so the lightbox read the blank beside the drawing as part of the picture, and
// a low one got the browser's default height of 150px. Say the real size; the
// min-width stays, so a narrow page still scrolls the box sideways.
function withOwnSize(svg) {
  return svg.replace(/^<svg\b[^>]*>/, (tag) => {
    const w = /min-width: ([\d.]+)px/.exec(tag);
    const h = /min-height: ([\d.]+)px/.exec(tag);
    if (!w || !h || /\sviewBox=/.test(tag)) return tag;
    return tag
      .replace('width: 100%; height: 100%;', `width: ${w[1]}px; height: auto;`)
      .replace('<svg', `<svg viewBox="0 0 ${w[1]} ${h[1]}"`);
  });
}

async function drawPages(page, xmlText, names) {
  const out = [];
  for (let i = 0; i < names.length; i++) {
    const svg = await page.evaluate((xml, pageIndex) => {
      const el = document.createElement('div');
      el.className = 'mxgraph';
      // width 不設會讓 GraphViewer 把圖縮到容器寬度。
      el.setAttribute('data-mxgraph', JSON.stringify({
        xml: xml, page: pageIndex, highlight: '#0000ff',
        toolbar: null, resize: true, nav: false,
      }));
      document.body.appendChild(el);
      try {
        window.GraphViewer.createViewerForElement(el);
        const svgEl = el.querySelector('svg');
        return svgEl ? svgEl.outerHTML : null;
      } finally {
        // Removed even when the viewer throws: the next diagram drawn on
        // this page must find the document as empty as a fresh page's.
        el.remove();
      }
    }, xmlText, i);

    if (!svg) {
      throw new Error('drawio viewer produced no SVG for page ' + (i + 1) +
        ' (' + (names[i] || 'unnamed') + ')');
    }
    out.push(withOwnSize(svg));
  }
  return out;
}

async function bakeDrawioSvg(xmlText, opts) {
  const o = opts || {};
  const names = pageNamesOf(xmlText);
  counters.bakes++;
  if (!o.browser) {
    // No browser handed in: launch one for this call only, as before.
    const puppeteer = require('puppeteer');
    // v3.22.1: sandboxed where it works (lib/chromium.js).
    const browser = await require('./chromium.js').launchChromium(puppeteer);
    try {
      return await drawPages(await openViewerPage(browser, 'viewer'), xmlText, names);
    } finally {
      await browser.close();
    }
  }
  return onViewerPage(o.browser, 'viewer', (page) => drawPages(page, xmlText, names));
}

// Runs `job(page)` on the browser's page of that kind, after the jobs already
// queued on it.
async function onViewerPage(browser, kind, job) {
  const entry = viewerPageEntry(browser, kind);
  entry.uses++;
  const run = entry.chain.then(async () => job(await entry.page));
  entry.chain = run.then(() => {}, () => {});
  try {
    return await run;
  } catch (e) {
    // A diagram the viewer cannot draw leaves the page as it found it (the
    // finally in drawPages); a page or browser that went away does not.
    const page = await entry.page.catch(() => null);
    if (!page || page.isClosed() || page.md2docCrashed || !browser.connected) dropViewerPage(browser, kind, entry);
    throw e;
  }
}

// A .vsdx's bytes to the SVGs of its pages (background pages left out: Visio
// draws them into the pages that use them, and so does the importer).
const VSDX_IMPORT_TIMEOUT_MS = 60000;
async function bakeVsdxSvg(buf, opts) {
  const zip = vsdx.readZip(buf);
  const pages = vsdx.pagesOf(zip);
  const parts = vsdx.importerPartsOf(zip);
  const xml = await onViewerPage(opts.browser, 'vsdx', (page) => page.evaluate((entries, timeoutMs) => {
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // The four JSZip calls the importer makes, over parts Node has unpacked.
    window.JSZip = {
      support: { uint8array: true },
      loadAsync: () => Promise.resolve({
        files: Object.fromEntries(entries.map((e) => [e.name, e])),
        forEach: (fn) => entries.forEach((e) => fn(e.name, {
          name: e.name,
          async: (type) => Promise.resolve(
            type === 'base64' ? e.b64
              : type === 'string' ? new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes(e.b64))
                : type === 'arraybuffer' ? bytes(e.b64).buffer : bytes(e.b64)),
        })),
      }),
    };
    return new Promise((resolve, reject) => {
      // The importer answers a file it cannot follow by never calling back.
      const timer = setTimeout(() => reject(new Error('the Visio importer did not finish')), timeoutMs);
      const fail = (e) => { clearTimeout(timer); reject(new Error((e && e.message) || 'the Visio importer failed')); };
      try {
        new window.com.mxgraph.io.mxVsdxCodec().decodeVsdx(null,
          (out) => { clearTimeout(timer); resolve(out); }, null, fail);
      } catch (e) { fail(e); }
    });
  }, parts, VSDX_IMPORT_TIMEOUT_MS));
  // One <diagram> per page, in the order pagesOf() read them.
  const diagrams = String(xml).match(/<diagram\b[\s\S]*?<\/diagram>/g) || [];
  if (diagrams.length !== pages.length) {
    throw new Error('the Visio importer read ' + diagrams.length + ' of ' + pages.length + ' pages');
  }
  const kept = diagrams.filter((d, i) => !pages[i].background);
  return bakeDrawioSvg('<mxfile>' + kept.join('') + '</mxfile>', opts);
}

// v3.23.0 (perf): baked SVGs by source text. A render keeps one (the reader
// page embeds the body twice — `html` and `bodyHtml` — and a spec references
// one .drawio file from many places, so each distinct file is drawn once per
// render); the editor server keeps one for its whole session, so a commit
// that did not touch a .drawio file re-bakes nothing. The key is the SHA-256
// of the file's text: bakeDrawioSvg() draws every page whatever the fragment
// asked for, and reads nothing but the text, so equal text is equal output.
// An edited .drawio file is different text, hence a new key and a new bake.
// Failures are not stored (the next render tries again). Bounded by the
// SVGs' total length, oldest out first.
function createSvgMemo(opts) {
  const maxChars = (opts && opts.maxChars) || 32 * 1024 * 1024;
  const map = new Map();   // sha256 -> { svgs, chars }
  let chars = 0;
  const keyOf = (xml) => crypto.createHash('sha256').update(String(xml), 'utf8').digest('hex');
  return {
    get(xml) {
      const k = keyOf(xml);
      const hit = map.get(k);
      if (!hit) return undefined;
      map.delete(k);
      map.set(k, hit);     // most recently used goes last
      return hit.svgs.slice();
    },
    set(xml, svgs) {
      const k = keyOf(xml);
      const size = svgs.reduce((n, s) => n + s.length, 0);
      if (size > maxChars) return;
      const old = map.get(k);
      if (old) { chars -= old.chars; map.delete(k); }
      map.set(k, { svgs: svgs.slice(), chars: size });
      chars += size;
      for (const [key, v] of map) {
        if (chars <= maxChars) break;
        map.delete(key);
        chars -= v.chars;
      }
    },
    get size() { return map.size; },
  };
}

module.exports = {
  isDrawioXml, pageNamesOf, findPage, pageRefsOf, resolvePageIndex, bakeDrawioSvg, bakeVsdxSvg, drawioStampOf, createSvgMemo,
  stats: () => Object.assign({}, counters),
};
