'use strict';
// What the reader page never uses, left out of the file a reader is handed: the
// comments of lib/md2doc.js's <style> and scripts, and the rules of the edit page
// (.ed-…), which share that stylesheet. The edit page itself is not touched.
//
// Only md2doc's own blocks are read, each found by its place in the template;
// nothing the document holds is. test/reader-slim.test.js proves the scripts are
// the same programs, and that no kept element loses a rule that matched it.

const EDITOR_NAME = /[.#]ed-|\[data-ed-/;

// The index just past the string, comment or bracket pair that starts at `i`.
function skip(css, i) {
  const c = css[i];
  if (c === '/' && css[i + 1] === '*') {
    const end = css.indexOf('*/', i + 2);
    return end < 0 ? css.length : end + 2;
  }
  if (c === '"' || c === "'") {
    for (let j = i + 1; j < css.length; j++) {
      if (css[j] === '\\') j++;
      else if (css[j] === c) return j + 1;
    }
    return css.length;
  }
  if (c === '(' || c === '[' || c === '{') {
    const close = { '(': ')', '[': ']', '{': '}' }[c];
    let j = i + 1;
    while (j < css.length && css[j] !== close) j = skip(css, j);
    return j + 1;
  }
  return i + 1;
}

function withoutComments(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    if (css[i] === '/' && css[i + 1] === '*') { i = skip(css, i); continue; }
    const quoted = css[i] === '"' || css[i] === "'";
    const next = quoted ? skip(css, i) : i + 1;
    out += css.slice(i, next);
    i = next;
  }
  return out;
}

// Commas inside brackets and strings do not separate.
function splitList(text) {
  const parts = [];
  let from = 0;
  for (let i = 0; i < text.length;) {
    if (text[i] === ',') { parts.push(text.slice(from, i)); from = ++i; } else i = skip(text, i);
  }
  return parts.concat(text.slice(from));
}

// Whether a selector can only match on the edit page. Inside :not() an editor
// name proves nothing; inside :is(), :where() and :has() every branch must be one.
function editorOnly(selector) {
  let own = '';
  for (let i = 0; i < selector.length;) {
    const next = skip(selector, i);
    if (selector[i] !== '(') { own += selector.slice(i, next); i = next; continue; }
    if (/:(?:is|where|has)$/.test(own) && splitList(selector.slice(i + 1, next - 1)).every(editorOnly)) return true;
    own += '()';
    i = next;
  }
  return EDITOR_NAME.test(own);
}

function readerRules(css) {
  let out = '';
  for (let i = 0; i < css.length;) {
    let j = i;
    while (j < css.length && css[j] !== '{' && css[j] !== ';') j = skip(css, j);
    if (css[j] !== '{') { out += css.slice(i, j + 1); i = j + 1; continue; }
    const head = css.slice(i, j);
    const end = skip(css, j);
    const body = css.slice(j + 1, end - 1);
    const at = /^\s*@([\w-]+)\s*([\w-]*)/.exec(head);
    if (at && /^(?:media|supports|container|layer)$/.test(at[1])) {
      const inner = readerRules(body);
      if (inner.trim()) out += head + '{' + inner + '}';
    } else if (at) {
      if (!(/keyframes$/.test(at[1]) && /^ed-/.test(at[2]))) out += css.slice(i, end);
    } else {
      const all = splitList(head);
      const kept = all.filter((s) => !editorOnly(s));
      if (kept.length === all.length) out += css.slice(i, end);
      else if (kept.length) out += /^\s*/.exec(head)[0] + kept.join(',').trim() + ' {' + body + '}';
    }
    i = end;
  }
  return out;
}

function slimCss(css) {
  const rules = readerRules(withoutComments(css));
  // The theme's colours for the edit page and the waveform editor, once no kept rule reads them.
  return rules.replace(/--md-(?:ed|wave)-[\w-]+: [^;{}]*; ?/g, (def) =>
    (rules.includes('var(' + def.slice(0, def.indexOf(':')) + ')') ? def : ''))
    .replace(/[ \t]+$/gm, '').replace(/\n{2,}/g, '\n');
}

// Whole-line comments only: finding one that follows code would need a parser.
function slimJs(js) {
  const out = [];
  let inBlock = false;
  for (const line of js.split('\n')) {
    const t = line.trim();
    if (inBlock) { inBlock = !t.endsWith('*/'); continue; }
    if (t === '' || t.startsWith('//')) continue;
    if (t.startsWith('/*') && (t.indexOf('*/') < 0 || t.indexOf('*/') === t.length - 2)) { inBlock = !t.endsWith('*/'); continue; }
    out.push(line);
  }
  return out.join('\n');
}

const memo = new Map();   // the same few blocks for every document
function once(fn, text) {
  let r = memo.get(text);
  if (r === undefined) {
    r = fn(text);
    if (memo.size >= 16) memo.clear();
    memo.set(text, r);
  }
  return r;
}

function replaceBlock(html, from, open, close, fn) {
  const start = from < 0 ? -1 : html.indexOf(open, from);
  const end = start < 0 ? -1 : html.indexOf(close, start);
  if (end < 0) throw new Error('slimReaderPage: ' + open + ' block not found');
  const at = start + open.length;
  return html.slice(0, at) + once(fn, html.slice(at, end)) + html.slice(end);
}

// A finished reader page. lastIndexOf: the document's text comes before all of them.
function slimReaderPage(html) {
  let out = replaceBlock(html, html.indexOf('</title>'), '<style>', '</style>', slimCss);
  const runtime = out.lastIndexOf('<!-- Reader runtime -->');
  out = replaceBlock(out, runtime, '<script type="text/javascript">', '</script>', slimJs);
  const own = '<script data-md2doc-diagram-page>';
  const page = out.lastIndexOf(own, runtime);
  if (page >= 0) out = replaceBlock(out, page, own, '</script>', slimJs);
  // Each of these data tags is followed by its script; a page may have neither.
  for (const data of ['<script id="md2doc-section-source"', '<script id="md2doc-theme-data"']) {
    const at = out.lastIndexOf(data);
    if (at > runtime) out = replaceBlock(out, at, '<script>', '</script>', slimJs);
  }
  return out;
}

module.exports = { slimReaderPage, slimCss, editorOnly };
