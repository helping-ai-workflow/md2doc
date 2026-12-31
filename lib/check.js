'use strict';
// `md2doc --check`: what in a Markdown file a reader would not see as written,
// with the line it is on. The document is rendered for real (lib/md2doc.js,
// opts.report), so a diagram, a picture or a Visio page is judged by the code
// that draws it; this file adds the line numbers and the faults a render says
// nothing about (a link to no place, a lost table cell, a misspelt fence).
//
// level: 'error'     something written is missing, broken or shown as raw text
//        'warning'   it renders, but probably not as meant
//        'unchecked' it could not be judged here (no browser to draw it with)

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const katex = require('katex');
const { marked } = require('marked');
const md2doc = require('./md2doc.js');
const { parseFrontMatter } = require('./spec-syntax.js');
const waveCodec = require('./editor/wave-codec.js');
const numbering = require('./numbering.js');

const LEVEL = {
  'visio-unsaved': 'warning', 'image-large': 'warning', 'wavedrom-label': 'warning', 'image-type': 'warning', 'graphviz-lines': 'warning',
  'no-browser': 'unchecked', 'mermaid-live': 'unchecked',
};
const DRAWN_FENCES = ['wavedrom', 'mermaid', 'dot', 'graphviz', 'math'];
const FOREIGN_FENCES = new Set(['plantuml', 'puml', 'd2', 'drawio', 'vega', 'vega-lite', 'ditaa', 'nomnoml', 'bytefield', 'chart']);
const EXTERNAL = /^(?:[a-z][a-z0-9+.-]+:|\/\/)/i;

const plain = (message) => String(message).replace(/^\[WARN\] /, '').replace(', left as-is:', ':').replace('resolved against', 'looked in');

function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const nearest = (word, list, max) => {
  let best = null;
  let d = max + 1;
  for (const x of list) { if (Math.abs(x.length - word.length) >= d) continue; const n = editDistance(word, x); if (n < d) { d = n; best = x; } }
  return best;
};

// Every token with the offset it starts at. A token's raw is searched for from
// where the last one ended, inside its parent; a list item or a quote strips
// its prefix from the lines it holds, so there the first line is looked for.
function placed(tokens, text) {
  const out = [];
  const visit = (list, from, to, parent) => {
    let at = from;
    for (const t of list || []) {
      if (!t || typeof t.raw !== 'string') continue;
      let start = text.indexOf(t.raw, at);
      let end = start + t.raw.length;
      if (start < 0 || start >= to || !t.raw) {
        const first = t.raw.split('\n').map((l) => l.trim()).find(Boolean);
        start = first ? text.indexOf(first, at) : -1;
        if (start < 0 || start >= to) start = at;
        end = to;
        at = Math.min(to, start + (first ? first.length : 0));
      } else at = end;
      out.push({ t, start, parent });
      const kids = [];
      if (t.type === 'table') for (const row of [t.header].concat(t.rows)) for (const c of row) kids.push({ type: 'cell', raw: c.text, tokens: c.tokens });
      else if (t.type === 'list') kids.push(...t.items);
      else if (t.tokens) kids.push(...t.tokens);
      visit(kids, start, Math.max(end, start), t);
    }
  };
  visit(tokens, 0, text.length, null);
  return out;
}

// The cells a table row really has, by marked's own rule: every `|` splits, in
// a code span too, unless an odd number of backslashes stands before it.
function cellsOf(line) {
  const cells = [''];
  let slashes = 0;
  for (const ch of line) {
    if (ch === '|' && slashes % 2 === 0) cells.push('');
    else cells[cells.length - 1] += ch;
    slashes = ch === '\\' ? slashes + 1 : 0;
  }
  if (!cells[0].trim()) cells.shift();
  if (cells.length && !cells[cells.length - 1].trim()) cells.pop();
  return cells;
}

// HTML with its comments blanked out, line for line.
const uncommented = (html) => html.replace(/<!--[\s\S]*?(?:-->|$)/g, (c) => c.replace(/[^\n]/g, ' '));
const unescaped = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const TAG = /<[a-z](?:[^<>"']|"[^"]*"|'[^']*')*>/gi;
// The attributes `names` of every tag: [{ tag, value, at }].
function attributes(html, names) {
  const out = [];
  const re = new RegExp('\\s(?:' + names + ')\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'gi');
  for (const t of html.matchAll(TAG)) {
    for (const m of t[0].matchAll(re)) out.push({ tag: t[0].slice(1).split(/[\s>/]/)[0].toLowerCase(), value: unescaped(m[1] || m[2] || m[3] || ''), at: t.index + m.index });
  }
  return out;
}

const compiles = (src) => { try { return !!src.trim() && !!new vm.Script('(' + src + ')'); } catch (_) { return false; } };
const decoded = (s) => { try { return decodeURIComponent(s); } catch (_) { return s; } };

async function checkMarkdown(mdText, srcPath, opts = {}) {
  const text = String(mdText).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const dir = path.dirname(path.resolve(srcPath));
  const found = [];
  const add = (code, line, message, level) => {
    const f = { line, level: level || LEVEL[code] || 'error', code, message };
    if (!found.some((x) => x.line === line && x.code === code && x.message === message)) found.push(f);
  };

  const reports = [];
  const { bodyHtml } = await md2doc.renderMarkdown(text, path.resolve(srcPath), {
    warnWaveOverflow: srcPath, browserRef: opts.browserRef, report: (r) => reports.push(r),
  });

  const tokens = marked.lexer(text);
  const all = placed(tokens, text);
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  const lineAt = (at) => {
    let lo = 0;
    let hi = starts.length;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid; }
    return hi;
  };
  const lineOf = (p) => lineAt(p.start);
  const codes = all.filter((p) => p.t.type === 'code');
  const LANGS = { mermaid: ['mermaid'], wavedrom: ['wavedrom'], graphviz: ['dot', 'graphviz'] };
  const bySource = (src, kind) => codes.filter((p) => p.t.text === src && LANGS[kind].includes(p.t.lang));
  const pictures = all.flatMap((p) => (p.t.type === 'image' ? [{ href: p.t.href, line: lineOf(p) }]
    : p.t.type !== 'html' ? []
      : attributes(uncommented(p.t.raw), 'src|srcset').flatMap((a) => [a.value, ...a.value.split(',').map((x) => x.trim().split(/\s/)[0])]
        .map((href) => ({ href, line: lineAt(p.start + a.at + 1) })))));
  const byHref = (test, raw) => {
    const hits = pictures.filter((x) => test(x.href));
    if (hits.length) return hits.map((x) => x.line);
    const at = uncommented(text).indexOf(raw);
    // Only in an HTML comment: nobody sees it missing.
    return at >= 0 ? [lineAt(at)] : text.includes(raw) ? [] : [1];
  };

  // ── what the render reported ──
  const drawings = new Map();
  for (const r of reports) {
    if (r.code === 'drawing') { if (!drawings.has(r.b64)) drawings.set(r.b64, []); drawings.get(r.b64).push(r.href); continue; }
    if (r.code === 'path-space' || r.code === 'link-dead') continue;   // told below, for every kind of picture and link
    if (r.b64) {
      for (const href of new Set(drawings.get(r.b64) || [''])) {
        for (const line of byHref((h) => h === href, href)) {
          add(r.code, line, r.code === 'no-browser' ? `not checked: drawing ${href} needs a browser (${r.reason})` : `${href} could not be drawn: ${r.reason}`);
        }
      }
    } else if (r.srcs) {
      for (const src of r.srcs) for (const p of bySource(src, 'mermaid')) add(r.code, lineOf(p), `mermaid diagram not checked: ${r.code === 'no-browser' ? 'it needs a browser (' + r.reason + ')' : r.reason}`);
    } else if (r.code === 'graphviz-lines') {
      for (const p of bySource(r.src, 'graphviz')) add(r.code, lineOf(p), 'graphviz diagram is drawn without right-angle lines, because the drawing engine crashes on splines=ortho here: label the lines with label instead of xlabel, or remove splines=ortho');
    } else if (r.src !== undefined) {
      const kind = r.code.split('-')[0];
      const hits = bySource(r.src, kind);
      // The page draws it by running it as JavaScript, so what is not plain
      // data there may still be a diagram. Compiled here, never run.
      if (r.code === 'wavedrom-syntax' && compiles(r.src)) {
        for (const p of hits) add('wavedrom-live', lineOf(p), 'wavedrom diagram is drawn only when the page is opened, because it is not plain data: write values, no expressions and no ( ) around it', 'warning');
        continue;
      }
      const message = r.code === 'wavedrom-label' ? r.reason : `${kind} diagram is not drawn: ${r.reason}`;
      // Line n of the source is n lines below its opening fence.
      for (const p of hits) add(r.code, lineOf(p) + (r.line || 0), message);
      if (!hits.length) add(r.code, 1, message);
    } else {
      const same = r.code === 'visio-unsaved' ? (h) => decoded(h).split('#')[0] === decoded(r.href) : (h) => h === r.href;
      for (const line of byHref(same, r.href)) add(r.code, line, plain(r.message));
    }
  }

  // ── fences ──
  for (const p of codes) {
    if (p.t.codeBlockStyle === 'indented') continue;
    const line = lineOf(p);
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(p.t.raw);
    if (open && !new RegExp('\\n[ \\t]*' + open[1][0] + '{' + open[1].length + ',}[ \\t]*\\s*$').test(p.t.raw)) {
      if (!p.parent && p.t.text.trim()) add('fence-open', line, `this code block is never closed: everything below it is shown as code. End it with a line ${open[1]}`);
      else add('fence-open', line, `this ${open[1]} opens a code block that is never closed`, 'warning');
    }
    const lang = String(p.t.lang || '');
    const word = lang.trim().split(/\s+/)[0].toLowerCase();
    if (!word || DRAWN_FENCES.includes(lang)) {
      if (lang === 'wavedrom') {
        const parsed = waveCodec.parseSource(p.t.text);
        if (parsed.ok && !md2doc.waveDocIsDrawable(parsed.doc)) {
          add('wavedrom-syntax', line, 'wavedrom diagram is not drawn: it needs a signal list, a reg list or an assign list');
        }
      }
      continue;
    }
    const near = DRAWN_FENCES.includes(word) ? word
      : word.length >= 6 && !FOREIGN_FENCES.has(word) ? nearest(word, ['wavedrom', 'mermaid', 'graphviz'], 2) : null;
    if (near) add('fence-name', line, `a \`${lang}\` block is shown as code, not drawn: write exactly ${near} after the fence`);
    else if (FOREIGN_FENCES.has(word)) {
      add('fence-name', line, `md2doc does not draw \`${word}\` blocks, the source is shown: use mermaid, dot or wavedrom, or a picture`, 'warning');
    }
  }

  // ── formulas ──
  for (const p of all) {
    const math = p.t.type === 'inlineKatex' || p.t.type === 'blockKatex' || (p.t.type === 'code' && p.t.lang === 'math');
    if (!math) continue;
    try { katex.renderToString(p.t.text, { throwOnError: true, strict: 'ignore', displayMode: p.t.type !== 'inlineKatex' }); } catch (e) {
      add('math-syntax', lineOf(p), 'formula is not drawn: ' + String(e.message).replace(/^KaTeX parse error: /, '').replace(/[\u0332\u0333]/g, '').split('\n')[0]);
    }
  }

  // ── tables ──
  const ALIGN_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/;
  for (const p of all) {
    if (p.t.type === 'table') {
      const first = lineOf(p);
      p.t.raw.replace(/\n+$/, '').split('\n').forEach((row, i) => {
        const cells = i < 2 ? [] : cellsOf(row);
        if (!cells.slice(p.t.header.length).some((c) => c.trim())) return;
        add('table-cells', first + i, `this row has ${cells.length} cells but the header has ${p.t.header.length}: the rest is not shown. A | inside a cell, in code too, is written \\|`);
      });
    } else if (p.t.type === 'paragraph') {
      const rows = p.t.raw.split('\n');
      const i = rows.findIndex((l, n) => n > 0 && ALIGN_ROW.test(l) && rows[n - 1].includes('|'));
      if (i > 0) add('table-shape', lineOf(p) + i, `not read as a table: this line has ${cellsOf(rows[i]).length} columns and the header above it ${cellsOf(rows[i - 1]).length}`);
    }
  }

  // ── inline text: a paragraph's own words, everything else blanked out ──
  for (const p of all) {
    if (!p.t.tokens || !p.t.tokens.some((k) => k.type === 'text' || k.type === 'escape') || p.t.type === 'list_item' || p.t.type === 'blockquote') continue;
    const words = p.t.tokens.map((k) => (k.type === 'text' && !k.tokens ? k.raw : '\u0000'.repeat(k.raw.length))).join('');
    const written = p.t.tokens.map((k) => k.raw).join('');
    const lead = Math.max(0, p.t.raw.indexOf(p.t.tokens[0].raw));
    const at = (index) => lineOf(p) + (p.t.raw.slice(0, lead) + written.slice(0, index)).split('\n').length - 1;
    for (const m of words.matchAll(/!\[[^\]\n]*\]\(([^()<>"\n]*\.(?:png|jpe?g|gif|svg|webp|bmp|avif|drawio|vsdx|xml)(?:#[^()<>"\n]*)?)[^()<>\n]*\)/gi)) {
      const from = m.index + m[0].indexOf('](') + 2;
      const target = written.slice(from, from + m[1].length).trim();
      if (/\s/.test(target)) add('path-space', at(m.index), `a path with a space needs < > around it, shown as text: write (<${target}>)`);
    }
    for (const m of words.matchAll(/\[\^([^\]\s^]+)\]/g)) {
      add('footnote-missing', at(m.index), `${m[0]} is shown as text: no line starts with ${m[0]}:`, 'warning');
    }
    // `$` can be meant as itself, so only what looks like TeX, and only a warning.
    for (const m of words.matchAll(/\$([^\s$\u0000](?:[^$\n\u0000]*[^\s$\u0000])?)\$(?!\d)/g)) {
      if (/^[A-Za-z]{1,2}$|[\\^_{}=]/.test(m[1])) add('math-text', at(m.index), `${m[0]} is shown as text, not as a formula: put a space before the first $, and a space or one of . , : ? ! after the last`, 'warning');
    }
    const block = /(?:^|\n)[ \t]*\$\$[ \t]*\n/.exec(words);
    if (block) add('math-text', at(block.index + (block[0][0] === '\n' ? 1 : 0)), 'this $$ block is shown as text: put a blank line before it and the closing $$ on a line of its own', 'warning');
  }
  for (const p of all) {
    const m = p.t.type === 'blockquote' && !p.t.callout && /^ {0,3}>[ \t]*\[!(\w+)\]/.exec(p.t.raw);
    if (m) {
      add('callout-name', lineOf(p), `[!${m[1]}] is shown as text: ` + (/^(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)$/i.test(m[1])
        ? 'nothing may follow it on its line; start the text on the next > line' : 'use NOTE, TIP, IMPORTANT, WARNING or CAUTION'), 'warning');
    }
  }

  // ── links ──
  const ids = new Set(attributes(bodyHtml, 'id|name').map((a) => a.value));
  // GitHub names a heading's anchor by another rule (it keeps the - of --edit).
  const onGitHub = new Set();
  const times = new Map();
  for (const p of all) {
    if (p.t.type !== 'heading') continue;
    const slug = p.t.text.replace(/<[^>]*>/g, '').trim().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\- ]/gu, '').replace(/ /g, '-');
    const n = times.get(slug) || 0;
    times.set(slug, n + 1);
    onGitHub.add(n ? slug + '-' + n : slug);
  }
  const target = (href, line) => {
    if (!href || href === '#' || href === '#top' || EXTERNAL.test(href)) return;
    if (href[0] === '#') {
      const id = href.slice(1);
      if (ids.has(id) || ids.has(decoded(id))) return;
      const near = nearest(decoded(id).toLowerCase(), [...ids], Math.min(4, Math.floor(id.length / 3)));
      if (onGitHub.has(decoded(id))) {
        add('link-target', line, `#${decoded(id)} works on GitHub but not in md2doc's page` + (near ? ` (there it is #${near})` : '') + ': put <a id="…"></a> before the heading and link to that to serve both', 'warning');
        return;
      }
      add('link-target', line, `no heading or id "${decoded(id)}" in this file` + (near ? `; did you mean #${near}?` : ''));
      return;
    }
    const file = decoded(href.split(/[?#]/)[0]);
    if (file && !fs.existsSync(path.resolve(dir, file))) add('link-file', line, `linked file not found: ${file}`, 'warning');
  };
  // `[[ref-id, §sub]]` names a source; whether this file lists it is the project's rule, not told here.
  for (const p of all) {
    if (p.t.type === 'link') target(p.t.href, lineOf(p));
    else if (p.t.type === 'html') {
      for (const a of attributes(uncommented(p.t.raw), 'href')) if (a.tag === 'a') target(a.value, lineAt(p.start + a.at + 1));
    }
  }

  // ── numbers of figures, tables and sections ──
  // Warnings: a gap may be meant. Of a series only the first is told, since the
  // ones after it are off for the same reason.
  for (const f of numbering.faults(text.split('\n'))) {
    if (f.ref) add('reference-number', f.line + 1, `[${f.ref}](#${f.id}) names ${f.num}, but its target is ${f.want}`, 'warning');
    else {
      const what = { fig: 'figure', tab: 'table', sec: 'section' }[f.kind];
      add('number-order', f.line + 1, `${what} ${f.num} should be ${f.want} going by the ${what}s before it` + (f.more ? `; ${f.more} more after it are off` : ''), 'warning');
    }
  }

  // The front matter is not parsed as Markdown: a `---` block that is not read
  // as one becomes a rule and a heading.
  if (/^---[ \t]*\n[^\n]*:/.test(text) && !parseFrontMatter(text)) {
    add('front-matter', 1, 'the --- block at the top is not read as document info: use plain "key: value" lines between two --- lines', 'warning');
  }

  return found.sort((a, b) => a.line - b.line);
}

const EXIT_FOUND = 1;
const EXIT_UNCHECKED = 3;

// Checks the files, prints, → the exit code.
async function runCheck(inputs, { json, quiet, version }) {
  const { isUtf8Bytes } = require('./utf8.js');
  const browserRef = md2doc.makeLazyBrowserRef();
  const files = [];
  try {
    for (const input of inputs) {
      const bytes = fs.readFileSync(input);
      const findings = await checkMarkdown(bytes.toString('utf8'), input, { browserRef });
      if (!isUtf8Bytes(bytes)) findings.unshift({ line: 1, level: 'error', code: 'encoding', message: 'not UTF-8 text (Big5 or another encoding?): save it as UTF-8' });
      files.push({ file: input, findings });
    }
  } finally {
    await browserRef.closeIfOpen();
  }
  const every = files.flatMap((f) => f.findings);
  const count = (level) => every.filter((f) => f.level === level).length;
  const totals = { errors: count('error'), warnings: count('warning'), unchecked: count('unchecked') };
  if (json) process.stdout.write(JSON.stringify({ version, ...totals, files }, null, 2) + '\n');
  else {
    for (const { file, findings } of files) for (const f of findings) process.stdout.write(`${file}:${f.line}: ${f.level} ${f.code}: ${f.message}\n`);
    if (!quiet) {
      process.stdout.write(`md2doc --check: ${files.length} file${files.length === 1 ? '' : 's'}, ${totals.errors} errors, ${totals.warnings} warnings` +
        (totals.unchecked ? `, ${totals.unchecked} not checked` : '') + '\n');
    }
  }
  return totals.errors ? EXIT_FOUND : totals.unchecked ? EXIT_UNCHECKED : 0;
}

module.exports = { checkMarkdown, runCheck };
