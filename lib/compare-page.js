'use strict';
// Two versions of a document drawn as one page (docs/claude/compare.md): what
// lib/compare.js found, through the reader's own renderer, with the words that
// came and went marked and the list of changes where the outline stands. The
// same page is the edit page's 比較版本 view and the file 匯出 writes.
//
// What comes from the old version (its text, its HTML, its pictures) is data:
// the page's policy lets no script of the document run, in the view and in the
// exported file alike.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { compare, codeAtoms, closesItself, numTag, marked } = require('./compare.js');
const { highlightCode } = require('./highlight.js');
const { noId } = require('./compare-read.js');
const { hrefPath, localPath, readPicture } = require('./editor/old-versions.js');
const { parseFrontMatter } = require('./spec-syntax.js');
const waveCodec = require('./editor/wave-codec.js');
const diagramPage = require('./diagram-page.js');
const { IMAGE_MIME_BY_EXT, DRAWING_EXTS } = require('./image-types.js');
const { nonceOwnScripts, CONTENT_OPEN } = require('./page-nonce.js');

const VIEW_CSS = fs.readFileSync(path.join(__dirname, 'compare-view.css'), 'utf8');
const VIEW_JS = fs.readFileSync(path.join(__dirname, 'compare-view.js'), 'utf8');

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const NO_OLD_PICTURE = '找不到舊圖';

// ── pictures ──

// A definition that names anything else than what is drawn is a link: its file is not read.
const DRAWN = new Set(Object.keys(IMAGE_MIME_BY_EXT).concat(DRAWING_EXTS));

// Every address a picture is named by, in a text: ![](…) and <img src>, used or
// not. Reading one too many costs a file read, missing one a wrong picture.
function pictureNames(text) {
  const out = new Set();
  for (const m of text.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>\n]*)>|([^\s)]+(?:\([^\s)]*\)[^\s)]*)*))/g)) out.add(m[1] !== undefined ? m[1] : m[2]);
  for (const m of text.matchAll(/^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]*)>|(\S+))/gm)) out.add(m[1] !== undefined ? m[1] : m[2]);
  for (const m of text.matchAll(/<(?:img|source)\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) out.add(m[1] || m[2] || m[3] || '');
  const all = new Set();
  for (const h of out) { all.add(h); all.add(h.replace(/&amp;/g, '&').replace(/\\([!-/:-@[-`{-~])/g, '$1')); }
  return [...all].filter((h) => hrefPath(h) !== null && DRAWN.has(path.extname(hrefPath(h)).toLowerCase()));
}
const hashOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 32);
const fragmentOf = (href) => { const i = href.indexOf('#'); return i < 0 ? '' : href.slice(i); };

// The pictures of both versions by what is in them. An old one goes into `dir`,
// where the renderer reads it like any other file.
async function readPictures(oldText, newText, docPath, version, dir) {
  const base = path.dirname(path.resolve(docPath));
  const now = new Map();
  for (const h of pictureNames(newText)) {
    const bytes = readPicture(localPath(base, h));
    if (bytes) now.set(h, hashOf(bytes)); // else told by its address
  }
  const old = new Map();
  const names = pictureNames(oldText);
  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(names.slice(i, i + 8).map(async (h) => {
      const bytes = version.picture ? await version.picture(h) : null;
      if (!bytes) { old.set(h, bytes === false ? { key: 'gone:' + h, file: null } : null); return; }
      const key = hashOf(bytes);
      const file = path.join(dir, key + path.extname(hrefPath(h)).toLowerCase());
      if (!fs.existsSync(file)) fs.writeFileSync(file, bytes);
      old.set(h, { key, file });
    }));
  }
  return {
    keyOf(side, href) {
      if (hrefPath(href) === null) return href;
      if (side === 'new') return now.has(href) ? now.get(href) + fragmentOf(href) : href;
      const was = old.get(href);
      if (was) return was.key + fragmentOf(href);
      // Not to be had: with the same address on both sides nothing says that it changed.
      return now.has(href) ? now.get(href) + fragmentOf(href) : href;
    },
    // What to draw for an old picture: a file, an address elsewhere, or null.
    old(href) {
      if (hrefPath(href) === null) return href;
      const was = old.get(href);
      return was && was.file ? was.file + fragmentOf(href) : null;
    },
  };
}
const gonePicture = () => 'data:image/svg+xml;base64,' + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="48"><rect x="1" y="1" width="158" height="46" rx="6" fill="#f6f8fa" stroke="#8c959f" stroke-dasharray="4 4"/><text x="80" y="29" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#57606a">' + NO_OLD_PICTURE + '</text></svg>').toString('base64');

// ── what the renderer asks for (opts.compare in lib/md2doc.js) ──

const MARK = { mod: 'cmp-mod', ins: 'cmp-ins', del: 'cmp-del' };
// A class and the number of its change on the first tag of `html`.
function onFirstTag(html, mark) {
  return html.replace(/^(\s*<[a-z][a-z0-9]*)((?:\s[^<>"']*(?:"[^"]*"|'[^']*')?)*)/i, (m, open, rest) => {
    const own = /\sclass="([^"]*)"/.exec(rest);
    return open + attrs(mark, own ? own[1] : '') + (own ? rest.replace(own[0], '') : rest);
  });
}
function attrs(mark, own) {
  const cls = [own, MARK[mark.cls]].filter(Boolean).join(' ');
  return ' class="' + cls + '"' + (mark.cls === 'mod' ? '' : ' data-c="' + mark.ids[0] + '"');
}
// The ids of an old picture's line belong to the new one; a diagram's source is left alone.
const bare = (tokens, html) => (tokens[0].type === 'code' ? html : noId(html));
const shows = (html) => /\S/.test(html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, ''));

// Highlighted code cut into its lines, each closing what it opens.
function codeLines(text, lang) {
  const html = highlightCode(text, lang);
  if (html === null) return text.split('\n').map(esc);
  const open = [];
  return html.split('\n').map((line) => {
    const lead = open.join('');
    for (const m of line.matchAll(/<span[^>]*>|<\/span>/g)) { if (m[0][1] === '/') open.pop(); else open.push(m[0]); }
    return lead + line + '</span>'.repeat(open.length);
  });
}
// `ranges` of characters of a highlighted line, marked; a mark never spans a tag.
function markLine(html, ranges, tag) {
  let at = 0;
  let out = '';
  let on = false;
  const put = (want) => { if (want !== on) { out += want ? '<' + tag + '>' : '</' + tag + '>'; on = want; } };
  for (const m of html.matchAll(/<[^>]*>|&[a-z0-9#]+;|[\s\S]/giu)) {
    if (m[0][0] === '<') { put(false); out += m[0]; continue; }
    put(ranges.some(([s, e]) => at >= s && at < e));
    out += m[0];
    at += m[0][0] === '&' && m[0].length > 1 ? 1 : m[0].length;
  }
  put(false);
  return out;
}

// The kinds of token lib/compare.js makes. marked looks its own up by name, so
// these are given to it once; `drawing` is the one whose parse is running, which
// begins right after install() and is never interrupted.
let drawing = null;
const OWN = ['cmpFigure', 'cmpCaption', 'cmpBlock', 'cmpCode'];
marked.use({ extensions: OWN.map((name) => ({ name, renderer(token) { return drawing.own[name].call(this, token); } })) });

class Drawing {
  constructor(found, pictures, page) {
    this.found = found;
    this.pictures = pictures;
    this.page = page;
    this.tokens = found.tokens;
    if (!this.tokens.links) this.tokens.links = {};
    this.newTokens = found.newTokens;
    this.mermaidMemo = page.mermaidMemo;
    this.oldSide = 0;
    this.attrs = attrs;
    const rows = found.frontMatter;
    if (rows) this.frontMatter = { entries: rows, title: (parseFrontMatter(page.newText) || {}).title, html: metaHtml(rows) };
  }
  // The address the renderer reads for a picture of the version being drawn.
  pictureOf(href) {
    if (!this.oldSide) return href;
    const file = this.pictures.old(href);
    return file === null ? gonePicture() : file;
  }
  asOld(draw) { this.oldSide++; try { return draw(); } finally { this.oldSide--; } }

  install(renderer, { escapeHtml }) {
    const self = this;
    const wrap = (name, draw) => { const base = renderer[name].bind(renderer); renderer[name] = function (token) { return draw.call(this, token, () => base(token)); }; };
    for (const name of ['paragraph', 'heading', 'blockquote', 'table']) {
      wrap(name, (token, base) => (token.cmp ? onFirstTag(base(), token.cmp) : base()));
    }
    wrap('listitem', (token, base) => {
      let html = base();
      const first = token.tokens && token.tokens[0];
      if (token.cmp) html = onFirstTag(html, token.cmp);
      else if (token.cmpStart || (first && first.type === 'text' && first.cmp)) html = onFirstTag(html, { cls: 'mod' });
      if (token.cmpStart) html = html.replace(/^(\s*<li)/, '$1 data-c="' + token.cmpStart + '"');
      return token.cmpValue === undefined ? html : html.replace(/^(\s*<li)/, '$1 value="' + Number(token.cmpValue) + '"');
    });
    wrap('image', (token, base) => {
      if (!token.cmpOld && !self.oldSide) return base();
      return self.asOld(() => (self.pictures.old(token.href || '') === null ? '<span class="cmp-gone">' + NO_OLD_PICTURE + '</span>' : base()));
    });
    wrap('html', (token, base) => (token.cmpOld ? self.asOld(base) : base()));
    wrap('code', (token, base) => {
      // A waveform that cannot be drawn says so here: no engine goes on this page.
      if (token.lang === 'wavedrom' && !drawable(token.text)) return '\n' + diagramPage.errorHtml('WaveDrom', token.text, null) + '\n';
      return base();
    });
    wrap('link', (token, base) => {
      const c = self.found.changes.find((x) => x.link && x.href === token.href && !/\]\([^]*\)$/.test(token.raw || ''));
      return c ? '<span class="cmp-link" data-c="' + c.id + '">' + base() + '</span>' : base();
    });
    const own = this.own = {};
    drawing = this;
    const parse = (ctx, tokens) => ctx.parser.parse(tokens);
    own.cmpFigure = function (t) {
      const side = (name, label, html) => '<div class="cmp-side" data-side="' + name + '" data-name="' + label + '">' + html + '</div>';
      return '\n<div class="cmp-fig" data-c="' + t.id + '" data-show="new"><div class="cmp-sw"><button type="button" data-f="old" aria-pressed="false">舊圖</button><button type="button" data-f="new" aria-pressed="true">新圖</button></div>' +
        side('old', '舊圖', self.asOld(() => bare(t.old, parse(this, t.old)))) + side('new', '新圖', parse(this, t.now)) + '</div>\n';
    };
    own.cmpCaption = function (t) {
      const text = t.num ? escapeHtml(t.now).replace(t.num, () => numTag(t.was) + t.num + '</span>') : (t.old ? '<del data-c="' + t.id + '">' + escapeHtml(t.old) + '</del>' : '') + (t.now ? '<ins data-c="' + t.id + '">' + escapeHtml(t.now) + '</ins>' : '');
      const html = parse(this, [t.token]);
      const put = html.replace(/<figcaption>[\s\S]*?<\/figcaption>/, () => '<figcaption>' + text + '</figcaption>');
      return put !== html ? put : html + '<p class="md-caption md-caption-below">' + text + '</p>\n';
    };
    own.cmpBlock = function (t) {
      const draw = () => parse(this, t.tokens);
      const source = '<pre class="cmp-source"><code>' + escapeHtml(t.tokens[0].raw.trim()) + '</code></pre>';
      const box = (html) => '<div class="cmp-block ' + MARK[t.cls] + '" data-c="' + t.id + '">' + html + '</div>\n';
      if (!t.html) return box(t.old ? self.asOld(() => bare(t.tokens, draw())) : draw());
      const text = t.tokens[0].raw;
      const whole = closesItself(text) && shows(text);
      // A tag that opens or closes alone: its source, and what it does where it stands.
      if (!whole) return box(source) + (t.old ? '' : draw());
      return box(t.old ? self.asOld(() => noId(draw()).replace(/<(script|style|template|iframe|object|embed)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '')) : draw());
    };
    own.cmpCode = (t) => codeHtml(t);
  }

  // A section number with marks on it, or in a marked heading, gets the
  // reader's own span as well (renderer.heading).
  sectionNumber(html) {
    return html.replace(/^(<(?:ins|del)\b[^>]*>)(\d+(?:\.\d+)*\.?)(\s)/, '$1<span class="sec">$2</span>$3')
      .replace(/^((?:<(ins|del|span)\b[^>]*>[\d.]+<\/\2>|[\d.]+)+\.?)(\s)/, (m, number, tag, space) => (/</.test(number) ? '<span class="sec">' + number + '</span>' + space : m));
  }

  // The list, in the order the page has the changes.
  listHtml(body) {
    const at = new Map();
    for (const m of body.matchAll(/\sdata-c="(\d+)"|class="cmp-num"/g)) { const id = m[1] ? String(this.found.alias.get(Number(m[1])) || m[1]) : 'num'; if (!at.has(id)) at.set(id, m.index); }
    const pos = (c) => { const p = at.get(c.type === 'num' ? 'num' : String(c.id)); return c.type === 'num' ? Infinity : p === undefined ? 1e15 : p; };
    this.changes = this.found.changes.slice().sort((a, b) => pos(a) - pos(b) || a.id - b.id);
    const n = this.changes.length;
    return '<nav class="cmp-list" aria-label="修改清單"><b>' + n + ' 處修改</b>' + this.changes.map((c) =>
      '<button type="button" data-g="' + c.id + '" class="' + (c.type === 'add' ? 'add' : c.type === 'del' ? 'del' : 'mod') + '"><i>' + esc(c.place) + '</i><span>' + esc(c.text) + '</span></button>').join('') + '</nav>';
  }
}
function drawable(text) {
  const { waveDocIsDrawable } = require('./md2doc.js');
  const p = waveCodec.parseSource(text);
  return p.ok && waveDocIsDrawable(p.doc);
}

function codeHtml(t) {
  const langOf = (n) => String((n.token && n.token.lang) || '').trim();
  const rows = t.rows;
  const old = rows.some((r) => r.o !== null && r.o !== undefined && (r.n === null || r.id)) ? codeLines(t.old.code.join('\n'), langOf(t.old)) : [];
  const now = codeLines(t.now.code.join('\n'), langOf(t.now));
  const line = (html, cls, id) => '<span class="cmp-line' + (cls ? ' ' + cls : '') + '"' + (id ? ' data-c="' + id + '"' : '') + '>' + (html || ' ') + '</span>';
  const spans = (text, runs, side) => { const atoms = codeAtoms(text); return runs.filter((r) => r[side][0] < r[side][1]).map((r) => [atoms[r[side][0]].s, atoms[r[side][1] - 1].e]); };
  const has = (x) => x !== null && x !== undefined;
  const out = rows.map((r) => {
    if (!r.id) return line(now[r.n]);
    const runs = r.words && r.words.runs;
    const del = has(r.o) ? line(runs ? markLine(old[r.o], spans(t.old.code[r.o], runs, 'o'), 'del') : old[r.o], 'cmp-del', r.id) : '';
    const ins = has(r.n) ? line(runs ? markLine(now[r.n], spans(t.now.code[r.n], runs, 'n'), 'ins') : now[r.n], 'cmp-ins', r.id) : '';
    return del + ins;
  }).join('');
  const from = langOf(t.old);
  const to = langOf(t.now);
  const lang = from === to || !t.cmp ? '' : '<div class="cmp-lang" data-c="' + t.cmp.ids[0] + '"><del>' + esc(from || '純文字') + '</del> <ins>' + esc(to || '純文字') + '</ins></div>';
  return '<div class="code-block cmp-code">' + lang + '<pre><code class="hljs">' + out + '</code></pre></div>\n';
}

function metaHtml(rows) {
  const value = (r, v) => (r.nested ? '<span class="doc-meta-raw">' + esc(v) + '</span>' : esc(v));
  return '<dl class="doc-meta" data-front-matter>' + rows.map((r) => {
    const tag = { ins: 'ins', del: 'del' }[r.cls];
    const put = (html) => (tag ? '<' + tag + ' data-c="' + r.id + '">' + html + '</' + tag + '>' : html);
    const now = r.cls === 'mod'
      ? (r.was ? '<del data-c="' + r.id + '">' + value(r, r.was) + '</del>' : '') + (r.value ? '<ins data-c="' + r.id + '">' + value(r, r.value) + '</ins>' : '')
      : put(value(r, r.value));
    return '<dt>' + put(esc(r.label)) + '</dt><dd>' + now + '</dd>';
  }).join('') + '</dl>';
}

// ── the page ──

const ARROW = (d) => '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
// `name` is null where there is no old version yet: only the picker is of use then.
function barHtml(name, count, live) {
  const old = '舊版：' + (name === null ? '請選擇' : name);
  const label = '<span><span class="cmp-w">舊版：</span>' + esc(name === null ? '請選擇' : name) + '</span>';
  return '<header class="cmp-bar" role="toolbar" aria-label="比較版本">' +
    (live ? '<button type="button" class="cmp-old" aria-haspopup="true" aria-expanded="false" title="' + esc(old) + '">' + label + ' ▾</button>' : '<b class="cmp-old" title="' + esc(old) + '">' + label + '</b>') +
    '<span class="cmp-mut">和' + (live ? '目前內容' : '新版') + '比較</span><span class="cmp-sp"></span>' +
    (live ? '<button type="button" class="cmp-undo" hidden>復原</button>' : '') +
    '<span class="cmp-steps"><button type="button" class="cmp-prev" aria-label="上一處" title="上一處"' + (count ? '' : ' disabled') + '>' + ARROW('<path d="m5 12 7-7 7 7"/><path d="M12 19V5"/>') + '</button>' +
    '<span class="cmp-count" role="status">' + (count ? '共 ' + count + ' 處' : name === null ? '' : '沒有差異') + '</span>' +
    '<button type="button" class="cmp-next" aria-label="下一處" title="下一處"' + (count ? '' : ' disabled') + '>' + ARROW('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>') + '</button></span>' +
    (live ? '<button type="button" class="cmp-export" aria-haspopup="menu"' + (name === null ? ' disabled' : '') + '>匯出</button><button type="button" class="cmp-close" aria-label="離開比較" title="離開比較（Esc）">' + ARROW('<path d="M18 6 6 18"/><path d="m6 6 12 12"/>') + '</button>' : '') +
    '</header>';
}

// `old`: { name, text, picture(href) → Promise<Buffer|null> }. Answers
// { html, changes, lines }: the page, the changes in its order, each with the
// edit that takes it back, and the lines of `newText` those edits count in.
async function comparePage({ old, newText, docPath, live, browserRef, drawioMemo, mermaidMemo, report }) {
  const { renderMarkdown } = require('./md2doc.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-old-'));
  try {
    const pictures = await readPictures(old.text, newText, docPath, old, dir);
    const found = compare(old.text, newText, { assets: pictures });
    const page = new Drawing(found, pictures, { newText, mermaidMemo });
    const { html } = await renderMarkdown(newText, docPath, { compare: page, browserRef, drawioMemo, report: report || (() => {}) });
    return { html: finish(html, page, old.name, live), changes: page.changes, lines: found.lines };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* a temporary folder left behind is harmless */ }
  }
}
function finish(html, page, name, live) {
  const list = page.changes;
  const { alias } = page.found;
  if (alias.size) html = html.replace(/(\sdata-c=")(\d+)"/g, (m, a, id) => a + (alias.get(Number(id)) || id) + '"');
  const data = JSON.stringify({ live: !!live, none: name === null, changes: list.map((c) => ({ id: c.id, type: c.type, text: c.text, back: !!c.edit, file: !!c.file })) }).replace(/</g, '\\u003c');
  const cut = (at, put) => html.slice(0, at) + put + html.slice(at);
  html = cut(html.indexOf('</head>'), '<style>\n' + VIEW_CSS + '</style>\n');
  html = html.replace(/<body([^>]*)>\n/, (m, a) => '<body' + a + ' data-cmp' + (live ? ' data-cmp-live' : '') + (list.length ? '' : ' data-cmp-same') + '>\n' + barHtml(name, list.length, live) + '\n');
  html = html.replace(/<title>([\s\S]*?)<\/title>/, (m, t) => '<title>' + t + '（版本比較）</title>');
  const said = '<p class="cmp-print">和舊版「' + esc(name) + '」比較，' + (list.length ? '共 ' + list.length + ' 處修改' : '沒有差異') + '</p>\n';
  const column = CONTENT_OPEN.reader;
  html = html.replace(column, () => column + said);
  html = cut(html.lastIndexOf('</body>'), '<script id="md2doc-compare-data" type="application/json">' + data + '</script>\n<script>\n' + VIEW_JS + '\n</script>\n');
  // The view gets its policy from the server; a file has to carry its own.
  const nonce = crypto.randomBytes(18).toString('base64');
  if (!live) html = nonceOwnScripts(html, nonce, 'reader').replace('<meta charset="UTF-8">', (m) => m + '\n<meta http-equiv="Content-Security-Policy" content="script-src \'nonce-' + nonce + '\' \'strict-dynamic\'; object-src \'none\'; base-uri \'none\'">');
  return html;
}

module.exports = { comparePage };
