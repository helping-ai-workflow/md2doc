'use strict';
/* UMD, same shape as lineops.js / indent-clamp.js: `require`-able in node for
   the unit tests, and injected into the editor page as `window.md2docConvertMd`
   (lib/editor/server.js). client.js is inlined into the page as a plain
   <script>, not bundled, so a bare require('./convert-md.js') there would be
   an undefined identifier in the browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./inline-md.js'));
  else root.md2docConvertMd = factory(root.md2docInlineMd);
})(typeof self !== 'undefined' ? self : this, function (inlineMd) {

// Pure marker arithmetic for the S2 "轉換成" submenu (spec 3.2, 4.3).
//
// Why this module reads LINES and not the DOM: `serializeBlocks` reports any
// non-`li` block inside a span as unsupported (list-md.js:462-463), which is
// exactly the shape a conversion produces. Routing a conversion through the
// run re-serializer would make every li->heading refuse itself. Reading the
// source lines also means inline content is never re-escaped, so a `~5px` in
// the converted block survives as `~5px`.
//
// This module knows nothing about indent arithmetic. The caller owns the
// marker-width stack (spec 3.4) and passes the finished `indentPrefix` in.

const CONVERT_TARGETS = [
  { id: 'text', label: '文字' },
  { id: 'h1', label: '標題 1' },
  { id: 'h2', label: '標題 2' },
  { id: 'h3', label: '標題 3' },
  { id: 'h4', label: '標題 4' },
  { id: 'h5', label: '標題 5' },
  { id: 'h6', label: '標題 6' },
  { id: 'ul', label: '項目符號列表' },
  { id: 'ol', label: '編號列表' },
  { id: 'task', label: '待辦清單' },
  { id: 'code', label: '程式碼' },
  { id: 'quote', label: '引用' },
  // v3.28.0: the five callouts (`> [!NOTE]` …, lib/spec-syntax.js), each
  // labelled as its title row reads.
  { id: 'callout-note', label: '備註' },
  { id: 'callout-tip', label: '提示' },
  { id: 'callout-important', label: '重要' },
  { id: 'callout-warning', label: '警告' },
  { id: 'callout-caution', label: '注意' },
];

// v3.28.0: a callout's marker line, once the quote column is off it.
const CALLOUT_MARKER = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;
function calloutKindOf(target) {
  const m = /^callout-(note|tip|important|warning|caution)$/.exec(String(target));
  return m ? m[1] : null;
}

// A bullet is -, * or +; an ordinal is digits followed by . or ). The GFM task
// checkbox is parsed out of the CONTENT, not the marker (spec 3.4 errata), so
// it is stripped as a second, separate step.
const LI_MARKER = /^(\s*)(?:[-*+]|\d{1,9}[.)])(\s+)/;
const TASK_BOX = /^\[([ xX])\]\s+/;
// An ATX heading may carry NO content at all: measured against marked 14.1.4,
// '#', '##', '###', '## ##' and '#### #' all lex as a heading whose text is
// ''. Requiring `\s+` plus content refused them, and the user saw
// 此區塊的格式無法轉換 on an empty heading. The optional closing sequence is
// stripped separately, because '## ##' has one with no content in front of it.
const ATX = /^(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
// A closing sequence is a run of # at end of line, preceded by whitespace or
// by nothing at all. Measured: '## alpha#' keeps the '#' (no space in front)
// and '## alpha #x' keeps the whole tail (not a pure run).
const ATX_CLOSE = /(?:^|[ \t]+)#+$/;
const QUOTE = /^>\s?/;
// The OPENING fence: <=3 columns of indent, then a run of >=3 backticks or
// tildes, then an optional info string.
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/;

// Does `line` close a fence opened with `openRun`? Measured against marked
// 14.1.4, all four conditions are load-bearing:
//   '````\na\n```'   -> the '```' survives as CONTENT (too short)
//   '```\na\n~~~'    -> the '~~~' survives as CONTENT (wrong character)
//   '```\na\n```js'  -> the '```js' survives as CONTENT (info string)
//   '```\na\n    ```'-> the '    ```' survives as CONTENT (4 columns)
// while '```\na\n   ```' and '```js\na\n````' both DO close. Matching
// "looks like a fence" ate a line of the user's code in the first four cases.
function isClosingFence(line, openRun) {
  const m = String(line).match(/^( {0,3})(`{3,}|~{3,})[ \t]*$/);
  if (!m) return false;
  return m[2][0] === openRun[0] && m[2].length >= openRun.length;
}

// The longest fence-shaped run of `ch` in `body` -- i.e. the longest run that
// would CLOSE a fence made of `ch`. Measured: an inline run ('a ``` b') and a
// run indented 4+ columns never close, so neither inflates the fence; a run
// indented 0-3 columns does.
function longestClosingRun(body, ch) {
  const re = ch === '`' ? /^ {0,3}(`{3,})[ \t]*$/ : /^ {0,3}(~{3,})[ \t]*$/;
  let longest = 0;
  for (const line of body) {
    const m = String(line).match(re);
    if (m && m[1].length > longest) longest = m[1].length;
  }
  return longest;
}

// `target` matters to two kinds. A heading's text can read as another block once
// its `#` is gone (`## 1. Alpha`), so it is escaped unless it stays on such a
// line. A quote's items lose their markers in a heading, which is one line.
function stripMarker(sourceLines, blockKind, target) {
  const src = Array.isArray(sourceLines) ? sourceLines : [];
  if (src.length === 0) return { content: [], ok: false };

  if (blockKind === 'li') {
    const m = src[0].match(LI_MARKER);
    if (!m) return { content: [], ok: false };
    let first = src[0].slice(m[0].length);
    const box = first.match(TASK_BOX);
    if (box) first = first.slice(box[0].length);
    // v3.11: a MULTI-LINE li (a hard-wrapped item, or a hard break) converts
    // too. Its continuation lines belong to the item's own paragraph — any
    // nested block would have made the run unsupported and refused before
    // this — so each loses exactly the item's CONTENT column (the marker's
    // width: anything deeper keeps its relative indent) or, on a lazy line
    // indented less than that, all of its leading whitespace. That is not the
    // old blanket replace(/^\s+/, '') the code branch below refuses to guess
    // with: an over-indented line keeps its extra columns.
    const col = m[0].length;
    const rest = src.slice(1).map((l) => {
      let k = 0;
      while (k < col && l.charAt(k) === ' ') k++;
      return k === col ? l.slice(col) : l.replace(/^\s+/, '');
    });
    return { content: [first].concat(rest), ok: true };
  }

  if (blockKind === 'heading') {
    const m = src[0].match(ATX);
    // A setext heading (underlined with === or ---) is two lines and has no
    // marker to strip from line 1; treat it as content plus a discarded rule.
    if (!m) {
      if (src.length >= 2 && /^\s*(=+|-+)\s*$/.test(src[1])) {
        return { content: [src[0].trim()], ok: true };
      }
      return { content: [], ok: false };
    }
    const raw = m[2] === undefined ? '' : m[2];
    const text = raw.replace(ATX_CLOSE, '');
    const alone = !target || target === 'code' || /^h[1-6]$/.test(target);
    return { content: [alone ? text : inlineMd.escapeBlockStarts(text)], ok: true };
  }

  if (blockKind === 'blockquote') {
    const content = src.map((l) => l.replace(QUOTE, ''));
    // A callout's `[!KIND]` line is its marker, not its text.
    if (content.length && CALLOUT_MARKER.test(content[0])) content.shift();
    const items = /^h[1-6]$/.test(String(target)) ? quoteItems(content) : null;
    if (items) return { content: [].concat(...items.map((it) => it.lines)).filter((l) => l.trim() !== ''), ok: true };
    return { content, ok: true };
  }

  if (blockKind === 'code') {
    const open = src[0].match(FENCE_OPEN);
    // An INDENTED code block has no fence. Stripping four spaces would be a
    // guess, and a wrong one whenever the body is itself indented, so refuse.
    if (!open) return { content: [], ok: false };
    let end = src.length;
    if (end > 1 && isClosingFence(src[end - 1], open[2])) end -= 1;
    return { content: src.slice(1, end), ok: true };
  }

  // paragraph, html, anything else that owns its lines verbatim
  return { content: src.slice(), ok: true };
}

// ── A quote as list items ─────────────────────────────────────────────────
//
// A quote can hold a list, headings and quotes of its own. Behind one new
// marker they make `- - q`: an empty item around the real one. So each of its
// items is an item, at its depth; every other paragraph, heading and inner
// quote is an item too. Any other block (code, a table) is the content of one.
// A paragraph below an item's children goes last among them. null for a quote
// of plain paragraphs, which is one item as it stands, and for one holding a
// formula or html: their lines are not Markdown, so none is read as such.
const THEMATIC = /^\s*([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTED_ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
function holdsForeign(content) {
  let fence = null;
  return content.some((l) => {
    const text = l.replace(/^(?:\s*(?:>|(?:[-*+]|\d{1,9}[.)])(?=\s)))*\s*/, '');
    const f = FENCE_OPEN.exec(text);
    if (fence) { if (isClosingFence(text, fence)) fence = null; return false; }
    if (f && !(f[2][0] === '`' && f[3].includes('`'))) { fence = f[2]; return false; }
    return text.includes('$$') || text.includes('<!--') || /^<(?:[a-z][a-z0-9-]*(?=[\s/>]|$)|[/!?])/i.test(text) || /<[a-z][a-z0-9-]*(?:\s[^>]*)?$/i.test(text);
  });
}
function quoteItems(content) {
  if (holdsForeign(content)) return null;
  const items = [];
  let several = false;
  const open = []; // the items around the current line: { col, item }
  let cur = null; // the item whose paragraph is open
  let curCol = 0;
  let fence = null;
  let apart = true; // nothing above the line that it could continue
  const add = (depth, lines, checked, col) => {
    cur = { depth, lines, checked: !!checked };
    curCol = col;
    items.push(cur);
    return cur;
  };
  const indentOf = (l) => /^ */.exec(l)[0].length;
  const lines = content.map((l) => l.replace(/^[ \t]+/, (w) => w.replace(/\t/g, '    ')));
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    if (fence) {
      cur.lines.push(line.slice(Math.min(indentOf(line), curCol)));
      if (isClosingFence(line.slice(Math.min(indentOf(line), curCol)), fence)) { fence = null; apart = true; }
      continue;
    }
    if (line.trim() === '') { apart = true; continue; }
    let at = indentOf(line);
    let up = open.length;
    while (up && at < open[up - 1].col) up--;
    const base = up ? open[up - 1].col : 0;
    let m = at - base < 4 && !THEMATIC.test(line) ? QUOTED_ITEM.exec(line) : null;
    // Inside a paragraph only a list that starts at 1, with text, begins.
    if (m && !apart && cur && up === open.length && (!m[4] || (/^\d/.test(m[2]) && parseInt(m[2], 10) !== 1))) m = null;
    if (m) {
      several = true;
      open.length = up;
      const depth = up;
      let rest;
      let col;
      do { // `- - q`: one item, not an empty one around it
        rest = m[4] || '';
        const gap = (m[3] || ' ').length;
        col = m[1].length + m[2].length + (gap > 4 || !rest ? 1 : gap);
        if (gap > 4) rest = ' '.repeat(gap - 1) + rest;
        line = ' '.repeat(col) + rest;
        m = THEMATIC.test(rest) || gap > 4 ? null : QUOTED_ITEM.exec(line);
      } while (m);
      const box = TASK_BOX.exec(rest);
      if (box) rest = rest.slice(box[0].length);
      const head = ATX.exec(rest);
      if (head) rest = stripMarker([rest], 'heading', 'text').content[0];
      open.push({ col, item: add(depth, [rest], box && box[1] !== ' ', col) });
      apart = !!head || rest === '';
      const f = FENCE_OPEN.exec(rest);
      if (f) fence = f[2];
      continue;
    }
    const rest = line.slice(base);
    const f = FENCE_OPEN.exec(rest);
    const head = at - base < 4 ? ATX.exec(rest.trim()) : null;
    const quoted = at - base < 4 && QUOTE.test(rest.trim());
    if (!apart && cur && !f && !head && !quoted) {
      if (up === open.length && /^ {0,3}(?:=+|-+)[ \t]*$/.test(rest)) { apart = true; several = true; continue; } // a setext underline
      if (!THEMATIC.test(rest)) { cur.lines.push(line.slice(Math.min(at, curCol))); continue; }
    }
    open.length = up;
    const owner = up ? open[up - 1].item : null;
    if (quoted) {
      several = true;
      const inner = [];
      for (; i < lines.length && QUOTE.test(lines[i].trim()); i++) inner.push(lines[i].trim().replace(QUOTE, ''));
      i--;
      if (CALLOUT_MARKER.test(inner[0])) inner.shift();
      const sub = quoteItems(inner) || (inner.some((l) => l.trim()) ? [{ depth: 0, lines: inner, checked: false }] : []);
      sub.forEach((it) => items.push(Object.assign(it, { depth: it.depth + up })));
      cur = null;
      apart = true;
      continue;
    }
    if (head) { several = true; add(up, stripMarker([rest.trim()], 'heading', 'text').content, false, base); apart = true; continue; }
    let text = [THEMATIC.test(rest) ? '***' : rest.trimStart()];
    apart = text[0] === '***';
    several = several || apart;
    if (!f && /^ {4}/.test(rest)) { // indented code, whose columns an item would shift: fenced
      let to = i;
      for (let k = i; k < lines.length && (lines[k].trim() === '' || indentOf(lines[k]) >= base + 4); k++) if (lines[k].trim()) to = k;
      text = emitAs(lines.slice(i, to + 1).map((l) => l.slice(base + 4)), 'code', {});
      i = to;
      apart = true;
      several = true;
    }
    if (owner && owner === items[items.length - 1]) {
      cur = owner;
      curCol = base;
      if (owner.lines.join('') === '') owner.lines = text;
      else owner.lines.push('', ...text);
    } else add(up, text, false, base);
    if (f) fence = f[2];
  }
  return several ? items : null;
}

// The items a block becomes in a list: `{ ok, items: [{ depth, lines, checked }] }`.
function listItemsOf(sourceLines, blockKind, target) {
  const stripped = stripMarker(sourceLines, blockKind, target);
  if (!stripped.ok) return { ok: false, items: [] };
  if (blockKind !== 'blockquote') return { ok: true, items: [{ depth: 0, lines: stripped.content, checked: false }] };
  const from = stripped.content.findIndex((l) => l.trim() !== '');
  const lines = from < 0 ? [''] : stripped.content.slice(from).join('\n').trimEnd().split('\n');
  lines[0] = lines[0].trimStart();
  return { ok: true, items: quoteItems(lines) || [{ depth: 0, lines, checked: false }] };
}
// They as one list. `ordinal` is the first top item's number, `style` the
// marker of the list it joins (`*`, `)` …).
function emitItems(items, target, opts) {
  const o = opts || {};
  const cols = [];
  const counts = [o.ordinal || 1];
  const out = [];
  items.forEach((it) => {
    const d = Math.min(it.depth, cols.length);
    cols.length = d;
    counts.length = Math.min(counts.length, d + 1);
    if (counts[d] === undefined) counts[d] = 1;
    const lines = emitAs(it.lines, target, { ordinal: counts[d]++, checked: it.checked, indentPrefix: ' '.repeat(d ? cols[d - 1] : 0) });
    if (d === 0 && o.style) lines[0] = target === 'ol' ? lines[0].replace(/^(\d+)\./, '$1' + o.style) : o.style + lines[0].slice(1);
    cols.push(/^ *(?:\d+[.)]|[-*+]) /.exec(lines[0])[0].length);
    out.push(...lines);
  });
  return out;
}

function targetIsList(target) {
  return target === 'ul' || target === 'ol' || target === 'task';
}

function listAttrsFor(target) {
  if (target === 'ul') return { listType: 'ul', task: false };
  if (target === 'ol') return { listType: 'ol', task: false };
  if (target === 'task') return { listType: 'ul', task: true };
  return null;
}

// A heading is one line of the file: a line break that is meant (two spaces or a
// backslash before the line end) is written `<br>`, any other line end is a space.
// In code, a tag and a comment no line break is meant. In order: an escaped character,
// a code span, a run of backticks that opens none, a comment or a tag, a line end.
const LINE_ENDS = /\\[^\s]|(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)|`+|<!--[\s\S]*?-->|<\/?[A-Za-z][^<>]*>|(\\?)([ \t]*)\n[ \t]*/g;
function onOneLine(md) {
  return String(md).replace(LINE_ENDS, (all, ticks, slash, gap) => {
    if (gap === undefined) return all.replace(/[ \t]*\n[ \t]*/g, ' ');
    if (slash && gap === '') return '<br>';
    return (slash || '') + (/ {2}$/.test(gap) ? '<br>' : ' ');
  });
}

// A run of hash characters at the very end of a heading's text, set off by a
// space (or the whole text), reads as the ATX closing sequence and is dropped
// on the next parse; its first character is written escaped to keep it text.
function escapeClosingHashes(md) {
  return md.replace(/(^|[ \t])(#+)([ \t]*)$/, '$1\\$2$3');
}

function emitAs(content, target, opts) {
  const o = opts || {};
  const prefix = o.indentPrefix || '';
  const body = Array.isArray(content) ? content : [];

  if (target === 'text') return body.slice();

  if (/^h[1-6]$/.test(target)) {
    // Splitting would make one gesture produce two blocks: its lines are joined.
    const hashes = '#'.repeat(Number(target.slice(1)));
    const text = onOneLine(body.join('\n')).trim();
    // An EMPTY heading emits no trailing space, or converting '##' to a
    // heading of the same level would rewrite the line to '## '.
    return [text === '' ? prefix + hashes : prefix + hashes + ' ' + escapeClosingHashes(text)];
  }

  // A blank line inside is a bare `>` (v3.28.0: no trailing space).
  if (target === 'quote') return body.map((l) => prefix + (l === '' ? '>' : '> ' + l));

  const kind = calloutKindOf(target);
  if (kind) {
    return [prefix + '> [!' + kind.toUpperCase() + ']']
      .concat(body.map((l) => prefix + (l === '' ? '>' : '> ' + l)));
  }

  if (target === 'code') {
    // Negotiate the fence length. A body that itself contains a fence line
    // closed the block early: emitting ['```','before','```','after','```']
    // lexes as code,paragraph -- 'after' escapes into the document, and the
    // trailing fence opens an unterminated block. The opening run must be
    // strictly longer than any run in the body that could close it. Measured:
    // a TILDE run cannot close a backtick fence, so it does not count here,
    // despite what the fix request assumed.
    const fence = '`'.repeat(Math.max(3, longestClosingRun(body, '`') + 1));
    return [prefix + fence, ...body.map((l) => prefix + l), prefix + fence];
  }

  if (targetIsList(target)) {
    const marker = target === 'ol' ? String(o.ordinal || 1) + '. ' : '- ';
    const box = target === 'task' ? (o.checked ? '[x] ' : '[ ] ') : '';
    const head = prefix + marker + box + (body[0] !== undefined ? body[0] : '');
    // Continuations sit under the marker so they stay inside the item. The
    // checkbox is deliberately NOT counted: spec 3.4's errata measured
    // `- [ ] ` as contributing 2 columns, not 6, because GFM parses the box
    // out of the item's CONTENT rather than out of the CommonMark marker.
    const contIndent = ' '.repeat(marker.length);
    const rest = body.slice(1).map((l) => (l === '' ? '' : prefix + contIndent + l));
    return [head, ...rest];
  }

  return body.slice();
}

return { CONVERT_TARGETS, calloutKindOf, stripMarker, listItemsOf, emitItems, emitAs, targetIsList, listAttrsFor, escapeClosingHashes, onOneLine };
});
