'use strict';
// v3.30.0 (perf): Mermaid drawn at render time for the EDIT page.
//
// The reader bakes every diagram once per render (bakeMermaidHtml in
// lib/md2doc.js). The edit page drew every diagram live in the browser, at
// open and again for every rebuilt block, with a 3.3 MB engine on the page.
// Here the editor server's renders draw each distinct source once per session,
// light and dark, in the bake browser it already keeps (createBakeBrowser),
// on ONE page per browser that keeps the engine loaded (the draw.io viewer
// page's pattern, lib/drawio.js), and keep the result in a memo, so a commit
// that did not touch a diagram draws nothing.
//
// A source mermaid cannot draw is not baked (null): the edit page draws it
// live, which is what shows mermaid's own error box. No browser: nothing is
// baked, one warning, and no new launch for BROWSER_RETRY_MS.

const crypto = require('crypto');

// Body font / size / line height of the page the diagrams are drawn in: the
// reader's own body rule (bakeMermaidHtml reads the same three declarations
// off the rendered page; a unit row compares the two).
const BAKE_BODY_STYLE = 'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Helvetica Neue", Arial, "PingFang TC", "Microsoft JhengHei", "Noto Sans CJK TC", "Noto Sans TC", sans-serif; line-height: 1.65; font-size: 15px';
const MEMO_MAX = 512;
const BROWSER_RETRY_MS = 60 * 1000;
const PAGE_RECYCLE = 400;   // diagrams drawn on one page before a fresh one

const counters = { draws: 0, pageOpens: 0 };
const pages = new WeakMap();   // browser -> { page: Promise<Page>, uses, chain }

function keyOf(src) { return crypto.createHash('sha256').update(String(src), 'utf8').digest('hex'); }

// src -> { light, dark } | null (mermaid could not draw it). Most recently
// used last, oldest out past MEMO_MAX.
function createMermaidMemo() {
  const map = new Map();
  return {
    get(src) {
      const k = keyOf(src);
      if (!map.has(k)) return undefined;
      const v = map.get(k);
      map.delete(k); map.set(k, v);
      return v;
    },
    set(src, v) {
      const k = keyOf(src);
      map.delete(k); map.set(k, v);
      while (map.size > MEMO_MAX) map.delete(map.keys().next().value);
    },
    get size() { return map.size; },
    gaveUpUntil: 0,
    warm: false,             // a draw has landed: the browser and its page are up
    inflight: new Map(),     // src -> the background draw that files it
    last: Promise.resolve(),
    // Settles once every background draw started so far has filed its result.
    idle() { return this.last; },
  };
}

async function openPage(browser, enginePath) {
  const page = await browser.newPage();
  try {
    page.on('error', () => { page.md2docCrashed = true; });
    await page.setViewport({ width: 1440, height: 900 });
    // The reader's column is 1060px wide at a 1440x900 window with the sidebar
    // open (bakeMermaidHtml's reference); mermaid.render's scratch node takes
    // the body's width, so the body is that column here.
    await page.setContent('<!DOCTYPE html><html><head><meta charset="utf-8"><style>body { margin: 0; width: 1060px; ' +
      BAKE_BODY_STYLE + ' }</style></head><body></body></html>');
    await page.addScriptTag({ path: enginePath });
    counters.pageOpens++;
    return page;
  } catch (e) {
    page.close().catch(() => {});
    throw e;
  }
}

function pageEntry(browser, enginePath) {
  let entry = pages.get(browser);
  if (entry && entry.uses >= PAGE_RECYCLE) { dropPage(browser, entry); entry = null; }
  if (!entry) {
    entry = { page: openPage(browser, enginePath), uses: 0, chain: Promise.resolve() };
    entry.page.catch(() => { if (pages.get(browser) === entry) pages.delete(browser); });
    pages.set(browser, entry);
  }
  return entry;
}
function dropPage(browser, entry) {
  if (pages.get(browser) === entry) pages.delete(browser);
  entry.chain.then(() => entry.page).then((p) => p.close(), () => {}).catch(() => {});
}

function drawOn(page, jobs, lightVars, darkVars) {
  return page.evaluate(async (jobs, lightVars, darkVars) => {
    /* global mermaid */
    const cfg = (v) => ({ startOnLoad: false, theme: 'base', themeVariables: v, deterministicIds: true });
    const drop = (id) => { const s = document.getElementById('d' + id); if (s && s.parentNode) s.parentNode.removeChild(s); };
    const out = [];
    for (const job of jobs) {
      // The source as the host's textContent has it: between two newlines.
      const text = '\n' + job.src + '\n';
      let light;
      try {
        mermaid.initialize(cfg(lightVars));
        light = (await mermaid.render(job.id + '-l', text)).svg;
      } catch (e) {
        drop(job.id + '-l');
        out.push(null);
        continue;
      }
      let dark = null;
      try {
        mermaid.initialize(cfg(darkVars));
        const box = document.createElement('div');
        box.innerHTML = (await mermaid.render(job.id + '-d', text)).svg;
        const svg = box.querySelector('svg');
        // As the reader's dark bake and the runtime's drawDark mark theirs.
        if (svg) { svg.setAttribute('data-md2doc-recoloured', ''); svg.setAttribute('data-md2doc-live', ''); }
        dark = box.innerHTML;
      } catch (e) {
        drop(job.id + '-d');
      }
      out.push({ light, dark });
    }
    mermaid.initialize(cfg(lightVars));
    return out;
  }, jobs, lightVars, darkVars);
}

// Draws `todo` and files each result in the memo. Never throws.
async function drawIntoMemo(todo, browserRef, memo, opts) {
  let drawn = null;
  let browser = null;
  let entry = null;
  try {
    browser = await browserRef.get();
    entry = pageEntry(browser, opts.enginePath);
    entry.uses += todo.length;
    const run = entry.chain.then(async () => drawOn(await entry.page, todo, opts.lightVars, opts.darkVars));
    entry.chain = run.then(() => {}, () => {});
    drawn = await run;
    counters.draws += todo.length;
    memo.warm = true;
  } catch (e) {
    if (entry) {
      const page = await entry.page.catch(() => null);
      if (!page || page.isClosed() || page.md2docCrashed || !browser.isConnected()) dropPage(browser, entry);
    }
    if (!browser) memo.gaveUpUntil = Date.now() + BROWSER_RETRY_MS;
    const reason = (e && e.message) ? e.message.split('\n')[0] : String(e);
    // A server closing under a bake is not worth a line.
    if (!/closed|Target closed|Session closed/i.test(reason)) {
      console.error('[WARN] mermaid not pre-rendered for the edit page (' + reason + '); the page draws it instead');
    }
  }
  if (drawn) todo.forEach((job, k) => memo.set(job.src, drawn[k]));
}

// sources: string[]. → { drawn: Array<{ light, dark } | null>, pending: string[] }.
// `drawn` holds what the memo has; a source it does not have yet is null and
// is drawn in the BACKGROUND (memo.idle() settles
// once it is filed): a render never waits for Chromium to start, so opening a
// document is never slower than drawing live was, and the next render (or the
// next open) finds it. `pending`: the sources still being drawn. With opts.wait the misses are drawn first (tests).
// Never throws.
async function bakeMermaidSources(sources, browserRef, memo, opts) {
  const todo = [];
  const seen = new Set();
  for (const src of sources) {
    if (memo.get(src) !== undefined || seen.has(src) || memo.inflight.has(src)) continue;
    seen.add(src);
    todo.push({ src, id: 'md2doc-mermaid-' + keyOf(src).slice(0, 12) });
  }
  if (todo.length && Date.now() >= memo.gaveUpUntil) {
    const p = drawIntoMemo(todo, browserRef, memo, opts);
    todo.forEach((job) => memo.inflight.set(job.src, p));
    p.then(() => todo.forEach((job) => { if (memo.inflight.get(job.src) === p) memo.inflight.delete(job.src); }));
    memo.last = Promise.all([memo.last, p]).then(() => {});
  }
  if (opts.wait) await Promise.all(sources.map((src) => memo.inflight.get(src)).filter(Boolean));
  const drawn = sources.map((src) => memo.get(src) || null);
  const pending = sources.filter((src) => memo.get(src) === undefined && memo.inflight.has(src));
  return { drawn, pending };
}

module.exports = { createMermaidMemo, bakeMermaidSources, BAKE_BODY_STYLE, stats: () => Object.assign({}, counters) };
