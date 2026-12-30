'use strict';
/* UMD, same shape as lineops.js / indent-clamp.js / convert-md.js:
   `require`-able in node for the unit tests, and injected into the editor
   page as `window.md2docPasteMd` (lib/editor/server.js). client.js is
   inlined into the page as a plain <script>, not bundled, so a bare
   require('./paste-md.js') there would be an undefined identifier in the
   browser. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPasteMd = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// This module has one external dependency: turndown (HTML -> Markdown).
// server.js injects every editor module into the page as a plain <script>
// tag, in a fixed order (lib/editor/server.js) -- turndown's browser UMD
// build (node_modules/turndown/lib/turndown.browser.umd.js, which defines
// the global `TurndownService`) is one more such tag. Resolving turndown at
// FACTORY time -- a top-level `require('turndown')`, or reading
// `TurndownService` at module-eval time -- would silently coupled this
// module's *load order* to turndown's <script> tag landing before this
// one; reorder server.js's injection list and the factory throws before a
// single test runs, or before the page even paints. Resolving lazily,
// inside htmlToMarkdown, defers that lookup to the first call, by which
// point both node's `require` cache (node side) and the browser page's
// <script> tags (browser side) have already settled. There is no existing
// precedent for an external-module lookup in this codebase's editor
// modules (convert-md.js / lineops.js / indent-clamp.js / selection.js all
// have zero external dependencies), so this is a fresh pattern, not a
// copy of one.
function getTurndownService() {
  // Recomputed here (not read from the outer UMD wrapper's `root` param)
  // because that param belongs to the wrapper function, not to this
  // factory's lexical scope -- the factory is a sibling argument at the
  // IIFE call site, so it does not close over it.
  var root = typeof self !== 'undefined' ? self : this;
  return typeof require === 'function' ? require('turndown') : root.TurndownService;
}

// --- GFM extras turndown's core does not ship ------------------------------
//
// turndown's core rule set has no rule for <del>/<s>/<strike> or for
// <table>. The obvious fix is the `turndown-plugin-gfm` package, but the
// brief scopes package.json to exactly one new dependency (turndown) --
// adding a second package is out of scope for this track. These two rules
// are a deliberately small, from-scratch reimplementation of the same
// GFM shapes (not a copy of turndown-plugin-gfm's source), added via
// turndownService.addRule the same way any consumer of turndown extends it.

// A list item the way the editor writes one: `- a`, `1. a`, and all it holds set in to
// its text. Turndown's own rule pads the marker to four columns.
function addListItemRule(service) {
  service.addRule('listItemAsWritten', {
    filter: 'li',
    replacement: function (content, node) {
      var list = node.parentNode;
      var marker = '- ';
      if (list && list.nodeName === 'OL') {
        var start = Number(list.getAttribute('start') || 1);
        marker = (start + Array.prototype.indexOf.call(list.children, node)) + '. ';
      }
      var ends = /\n$/.test(content) ? '\n' : '';
      var text = content.replace(/^\n+|\n+$/g, '') + ends;
      return marker + text.replace(/\n(?=[^\n])/g, '\n' + ' '.repeat(marker.length)) + (node.nextSibling ? '\n' : '');
    }
  });
}

function addStrikethroughRule(service) {
  service.addRule('strikethrough', {
    filter: ['del', 's', 'strike'],
    replacement: function (content) {
      return '~~' + content + '~~';
    }
  });
}

// --- bold / italic next to punctuation (v3.17.5 R2) -------------------------
//
// CommonMark only takes a `*` run whose inside character, when it is
// punctuation (marked 14: \p{P}\p{S}), has whitespace, punctuation or the edge
// of the text on its outside. turndown's own strong / emphasis rules wrap
// blind, so a pasted `前面<b>「引號」</b>後面` became `前面**「引號」**後面` and
// the reader showed the asterisks. These two rules replace them and put
// `<!-- -->` (marked reads an HTML tag as punctuation) on a side that needs
// it -- the same separator, for the same rule, as walkChildren() in
// inline-md.js; the classes below are that file's FLANK_WS / FLANK_PUNCT.
// Whitespace at the edges never reaches them: turndown moves it outside
// first (`node.flankingWhitespace`), and a side that got some needs nothing.
//
// The outside character is read from the DOM, because the markdown around
// this node does not exist yet: the nearest text before / after it within the
// block, through bare inline wrappers. A neighbour that writes a delimiter or
// a bracket of its own there (a parent <b>, <a>, <code>...) is punctuation; an
// <img>, <br> or <hr> writes `)` or whitespace. Any other element with no text
// (a Word bookmark `<a name>`, an empty <span>, `<o:p>`) writes nothing and is
// looked past; the wrappers below write only their content (v3.17.5 final
// review I3: <u>, <sup>, <ins>... were missing, and an empty neighbour stopped
// the search).
//
// Before the run, the character is one UTF-16 unit, as marked reads it
// (`token.raw.slice(-1)`): an astral symbol there (📌) is a lone surrogate to
// it, a word character (final review I2).
var FLANK_WS = /\s/;
var FLANK_PUNCT = /[\p{P}\p{S}]/u;
var TRANSPARENT_INLINE = /^(SPAN|FONT|MARK|SMALL|BIG|ABBR|CITE|DFN|Q|TIME|DATA|BDI|BDO|U|INS|KBD|SAMP|VAR|LABEL|O:P)$/;
var WRITES_ITS_OWN = /^(IMG|BR|HR)$/;

function isWordish(ch) {
  return ch !== undefined && !FLANK_WS.test(ch) && !FLANK_PUNCT.test(ch);
}

function edgeChar(text, last) {
  if (!text) return undefined;
  return last ? text[text.length - 1] : Array.from(text)[0];
}

// Only an inline element's text is read as the neighbour. A block, or an
// element not on these lists, is a line edge or unknown: the answer is
// "not a word character", so no separator -- which can never put `<!--` at a
// line start, where marked reads it as an HTML block that ends the paragraph
// (re-review I1: `<div>前</div><b>「x」</b>`).
var MARKUP_INLINE = /^(STRONG|B|EM|I|DEL|S|STRIKE|A|CODE|SUB|SUP)$/;

// An element with no text writes nothing only when it is one of the inline
// elements above and nothing inside it writes either. An <img>, <br> or <hr>
// writes `)` or a line break (re-review C1: `<span><br></span>` was looked
// past, and the separator landed at the start of a line); a block -- or an
// element not on the lists -- writes a line edge even when empty (round 3,
// I1': `<p></p>` is a blank line). A bold / italic with no text is dropped by
// its own rule whatever it holds (`<b><br></b>`).
function writesNothing(el) {
  var name = el.nodeName;
  if (/^(STRONG|B|EM|I)$/.test(name) && !el.textContent.trim()) return true;
  if (!TRANSPARENT_INLINE.test(name) && !MARKUP_INLINE.test(name)) return false;
  for (var c = el.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1 && !writesNothing(c)) return false;
  }
  return true;
}

// The character a neighbour writes at the edge facing the run: its last (or
// first) descendant that writes anything. A <br> / <img> / <hr> there, or a
// block or unknown element on the way, answers undefined -- so
// `<span>前<br></span>` is a line edge, not 前.
function edgeOf(node, last) {
  if (node.nodeType === 3) return node.textContent ? edgeChar(node.textContent, last) : undefined;
  if (node.nodeType !== 1) return undefined;
  if (!TRANSPARENT_INLINE.test(node.nodeName) && !MARKUP_INLINE.test(node.nodeName)) return undefined;
  for (var c = last ? node.lastChild : node.firstChild; c; c = last ? c.previousSibling : c.nextSibling) {
    if (c.nodeType === 3 && !c.textContent) continue;
    if (c.nodeType === 1 && !c.textContent && writesNothing(c)) continue;
    if (c.nodeType !== 1 && c.nodeType !== 3) continue;
    return edgeOf(c, last);
  }
  return undefined;
}

function outsideChar(node, dir) {
  for (var n = node; n; n = n.parentNode) {
    var sib = n[dir];
    while (sib && (sib.nodeType === 1 ? !sib.textContent && writesNothing(sib)
      : sib.nodeType !== 3 || !sib.textContent)) sib = sib[dir];
    if (sib) return edgeOf(sib, dir === 'previousSibling');
    var parent = n.parentNode;
    if (!parent || parent.nodeType !== 1 || !TRANSPARENT_INLINE.test(parent.nodeName)) return undefined;
  }
  return undefined;
}

function insideChar(md, last) {
  var chars = Array.from(md);
  if (last) {
    var i = chars.length - 1;
    while (i >= 0 && chars[i] === '*') i -= 1;
    return chars[i];
  }
  var j = 0;
  while (j < chars.length && chars[j] === '*') j += 1;
  return chars[j];
}

function flankedReplacement(delimiterOf) {
  return function (content, node, options) {
    if (!content.trim()) return '';
    // turndown moves the text's own edge whitespace outside, but not a <br>'s
    // `  \n` at an edge (final review): peel that too
    var lead = /^\s*/.exec(content)[0];
    var trail = /\s*$/.exec(content)[0];
    var delim = delimiterOf(options);
    var md = delim + content.slice(lead.length, content.length - trail.length) + delim;
    var ws = node.flankingWhitespace || { leading: '', trailing: '' };
    var before = !lead && !ws.leading && FLANK_PUNCT.test(insideChar(md, false) || '') &&
      isWordish(outsideChar(node, 'previousSibling'));
    var after = !trail && !ws.trailing && FLANK_PUNCT.test(insideChar(md, true) || '') &&
      isWordish(outsideChar(node, 'nextSibling'));
    return lead + (before ? '<!-- -->' : '') + md + (after ? '<!-- -->' : '') + trail;
  };
}

// A subscript or a superscript as the page writes one, `~x~` / `^x^`: where its text
// has a space, or beside a strike or another one, whose marks would run together, the tag.
function addScriptRule(service) {
  service.addRule('script', {
    filter: function (node) { return /^SU[BP]$/.test(tagOf(node)) && !node.hasAttribute('data-md2doc-fn'); },
    replacement: function (content, node) {
      if (!content.trim()) return content;
      var name = tagOf(node).toLowerCase();
      var mark = name === 'sub' ? '~' : '^';
      var beside = [node.previousSibling, node.nextSibling, node.parentNode].some(function (n) {
        return n && /^(DEL|S|STRIKE|SUB|SUP)$/.test(tagOf(n));
      });
      return !beside && content.indexOf(mark) === -1 && !/\s/.test(content) && !/\\$/.test(content) ? mark + content + mark
        : '<' + name + '>' + content + '</' + name + '>';
    }
  });
}

function addFlankingEmphasisRules(service) {
  service.addRule('strongFlanking', {
    filter: ['strong', 'b'],
    replacement: flankedReplacement(function (o) { return o.strongDelimiter; })
  });
  service.addRule('emphasisFlanking', {
    filter: ['em', 'i'],
    replacement: flankedReplacement(function (o) { return o.emDelimiter; })
  });
}

function isFirstTbody(el) {
  var prev = el.previousSibling;
  return (
    el.nodeName === 'TBODY' &&
    (!prev || (prev.nodeName === 'THEAD' && /^\s*$/.test(prev.textContent)))
  );
}

function isHeadingRow(tr) {
  var parent = tr.parentNode;
  if (!parent) return false;
  if (parent.nodeName === 'THEAD') return true;
  if (parent.firstChild !== tr) return false;
  if (parent.nodeName !== 'TABLE' && !isFirstTbody(parent)) return false;
  for (var i = 0; i < tr.childNodes.length; i += 1) {
    if (tr.childNodes[i].nodeName !== 'TH') return false;
  }
  return tr.childNodes.length > 0;
}

// Fix-round-1 (2026-09-03), Critical: a literal `|` in cell content used to
// pass through unescaped, so e.g. a Windows path or a bitwise-or expression
// silently added a phantom column -- every column to its right misaligned
// against the header. Escape any `|` that isn't already an escaped `\|`
// (the latter can arrive when a nested table's own already-escaped cell
// content is flattened into its parent cell, see cellMarkdown below).
//
// v3.17.7 F2: "already escaped" means an ODD run of backslashes before the
// `|`, which is how marked's splitCells() decides it (the parity rule
// v3.17.6 wrote down in table-md.js). The old test was one backslash, any
// run: text `a \| b` (turndown writes its backslash as `\\`) came out
// `a \\| b`, an even run, and the cell was cut in two (measured on 71fedaa).
function escapePipes(s) {
  return String(s).replace(/(\\*)\|/g, function (m, run) {
    return run.length % 2 ? m : run + '\\|';
  });
}

// v3.17.7 F2: code whose text has an odd backslash run before a `|` has no
// spelling in a GFM table cell. The backslash that keeps the pipe in the
// cell is the one GFM deletes before the code span is read, so the code
// shows one backslash fewer (or, with one backslash more, the run turns even
// and the pipe ends the cell); table-md.js refuses the same code (v3.17.6).
// Paste cannot refuse, so such a span is written as text with EVERY ASCII
// punctuation character backslash-escaped (CommonMark allows that for all
// of them): then nothing in it is read as markup -- not `<!--`, not an
// entity, not md2doc's `^sup^` / `~sub~` / `$math$`. turndown's own
// escape() leaves those alone (final review: `a<!-- \| -->` lost its text,
// `^2^` became superscript). The `|` comes out `\|`, an odd run, which
// escapePipes() then leaves as it is. Every character arrives; only the
// code style does not.
var ODD_BACKSLASH_PIPE = /(?:^|[^\\])(?:\\\\)*\\\|/;
function addUnspellableCellCodeRule(service) {
  service.addRule('unspellableCellCode', {
    filter: function (node) {
      if (node.nodeName !== 'CODE') return false;
      if (node.parentNode && node.parentNode.nodeName === 'PRE') return false;
      if (!ODD_BACKSLASH_PIPE.test(node.textContent || '')) return false;
      for (var p = node.parentNode; p; p = p.parentNode) {
        if (p.nodeName === 'TD' || p.nodeName === 'TH') return true;
      }
      return false;
    },
    replacement: function (content, node) {
      return (node.textContent || '').replace(/[!-\/:-@\[-`{-~]/g, '\\$&');
    }
  });
}

// Only the ROWS THIS TABLE OWNS -- direct <tr> children, and <tr> children
// one level down inside a <thead>/<tbody>/<tfoot>. A nested <table> sitting
// inside one of this table's <td> cells is two levels further down (tr ->
// td -> table -> tbody -> tr), so it is never reached by this walk and its
// rows can never be mistaken for this table's own rows.
function collectRows(table) {
  var rows = [];
  for (var i = 0; i < table.childNodes.length; i += 1) {
    var child = table.childNodes[i];
    if (child.nodeName === 'TR') {
      rows.push(child);
    } else if (child.nodeName === 'THEAD' || child.nodeName === 'TBODY' || child.nodeName === 'TFOOT') {
      for (var j = 0; j < child.childNodes.length; j += 1) {
        if (child.childNodes[j].nodeName === 'TR') rows.push(child.childNodes[j]);
      }
    }
  }
  return rows;
}

// `rowspan=0` is "to the end of the group". HTML caps both; so does this.
function spanOf(cell, name) {
  var n = parseInt(cell.getAttribute(name), 10);
  if (name === 'rowspan' && n === 0) return 65534;
  return n > 0 ? Math.min(n, name === 'colspan' ? 1000 : 65534) : 1;
}

// Converts ONE cell's own content (recursing through `service`, so a
// nested <table> inside this cell is itself converted by this same table
// rule -- see the module comment above addTableRules). The result is
// flattened to one line and pipe-escaped, so a nested table collapses into
// one escaped, single-line cell instead of leaking a stream of stray pipes
// into the parent row.
function cellMarkdown(cellNode, service) {
  var md = service.turndown(cellNode);
  return escapePipes(String(md).trim().replace(/\s*\n+\s*/g, ' '));
}

// The rows as a grid: [{ row, cells }], `cellText(cell)` in the column the cell
// stands in on the page. Every value keeps its own column: a merged cell writes
// its text once, in its first row and column, and the other places it covers
// are empty (GFM has no merged cells). A row hidden where it was copied counts
// for the merges and is left out. rowspan ends with its thead / tbody / tfoot.
function tableGrid(rows, cellText) {
  var below = []; // below[c]: rows still covered from above in column c
  return rows.map(function (row, r) {
    if (r > 0 && rows[r - 1].parentNode !== row.parentNode) below = [];
    var cells = [];
    var c = 0;
    function skipCovered() {
      while (below[c] > 0) { below[c] -= 1; cells[c] = ''; c += 1; }
    }
    for (var i = 0; i < row.childNodes.length; i += 1) {
      var cell = row.childNodes[i];
      if (!/^(TH|TD)$/.test(tagOf(cell))) continue;
      skipCovered();
      var down = spanOf(cell, 'rowspan');
      for (var s = spanOf(cell, 'colspan'), first = true; s > 0; s -= 1, first = false) {
        cells[c] = first ? cellText(cell) : '';
        below[c] = Math.max(down, below[c] || 0) - 1;
        c += 1;
      }
    }
    while (below.slice(c).some(function (n) { return n > 0; })) {
      cells[c] = '';
      if (below[c] > 0) below[c] -= 1;
      c += 1;
    }
    return { row: row, cells: cells };
  }).filter(function (r) { return !r.row.hasAttribute('data-md2doc-hidden'); });
}

function renderRowLine(cells) {
  return '| ' + cells.join(' | ') + ' |';
}

function padRow(cells, width) {
  var out = cells.slice();
  while (out.length < width) out.push('');
  return out;
}

// Fix-round-1, Important: rebuilds the WHOLE table from the DOM directly
// (rather than composing per-cell/per-row replacement strings the way the
// pre-fix version did) so column count can be normalized across every row
// before any markdown is emitted -- expanding merged cells and padding every
// row, header included, out to the table's widest row (see
// tableGrid/padRow above). That decision needs the full row set in
// hand; it cannot be made one row/cell at a time.
function renderTable(table, service) {
  var rows = collectRows(table);
  if (rows.length === 0) return '';

  var expanded = tableGrid(rows, function (cell) { return cellMarkdown(cell, service); });

  var width = 0;
  expanded.forEach(function (r) { if (r.cells.length > width) width = r.cells.length; });
  if (width === 0) return '';

  var headerIdx = -1;
  for (var i = 0; i < expanded.length; i += 1) {
    if (isHeadingRow(expanded[i].row)) { headerIdx = i; break; }
  }
  // No <thead>/<th> anywhere: promote the first row to the header slot so
  // the table still lexes as GFM, same as the pre-fix behavior.
  if (headerIdx === -1) headerIdx = 0;

  var lines = [];
  lines.push(renderRowLine(padRow(expanded[headerIdx].cells, width)));
  lines.push(renderRowLine(new Array(width).fill('---')));
  expanded.forEach(function (r, idx) {
    if (idx === headerIdx) return;
    lines.push(renderRowLine(padRow(r.cells, width)));
  });

  return '\n\n' + lines.join('\n') + '\n\n';
}

function addTableRules(service) {
  service.addRule('table', {
    filter: function (node) {
      return node.nodeName === 'TABLE';
    },
    replacement: function (content, node) {
      return renderTable(node, service);
    }
  });
}

// --- the clipboard's HTML, reduced to what its reader saw --------------------
//
// Office programs and browsers put more than the content in text/html: a style
// sheet, comments, hidden rows and notes, and weight or style given by CSS
// instead of by a tag. All of that is settled on the DOM before turndown
// reads it: its rules see content only.
// The browser's own parser: a test in node brings one as a global DOMParser (a
// require here would pull turndown's parser into the Windows zip, bundle.js).
function parseHtml(html) {
  return new DOMParser().parseFromString(html, 'text/html');
}

var NOT_CONTENT = /^(STYLE|SCRIPT|NOSCRIPT|TEMPLATE|HEAD|TITLE|DESC|META|LINK|BASE|XML|COL|COLGROUP)$/;
var BLOCK_TAG = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|CENTER|DD|DETAILS|DIV|DL|DT|FIGCAPTION|FIGURE|FOOTER|FORM|H[1-6]|HEADER|HR|LI|MAIN|NAV|OL|P|PRE|SECTION|SUMMARY|TABLE|TBODY|TD|TFOOT|TH|THEAD|TR|UL)$/;
var MARK_TAG = { B: 'b', STRONG: 'b', I: 'i', EM: 'i', DEL: 's', S: 's', STRIKE: 's' };
var MARKS = [['b', 'strong'], ['i', 'em'], ['s', 'del']];

function tagOf(node) { return String(node.nodeName).toUpperCase(); }

// One property of the element's own style attribute ('' when it has none). The
// name is matched whole: Word writes `mso-bidi-font-weight:normal` on real bold.
function styleOf(el, prop) {
  var css = (el.getAttribute && el.getAttribute('style')) || '';
  var found = '';
  css.split(';').forEach(function (part) {
    var at = part.indexOf(':');
    if (at > 0 && part.slice(0, at).trim().toLowerCase() === prop) found = part.slice(at + 1);
  });
  return found.replace(/!\s*important/i, '').trim().toLowerCase();
}

function inCell(node) {
  for (var p = node.parentNode; p; p = p.parentNode) if (/^(TD|TH)$/.test(tagOf(p))) return true;
  return false;
}

// Excel puts the end of a text its column is too narrow for in a display:none
// span: that is content. Word marks what is really hidden with mso-hide too.
function isHiddenNode(el) {
  if (styleOf(el, 'mso-hide') === 'all' || el.hasAttribute('hidden')) return true;
  return styleOf(el, 'display') === 'none' && !(tagOf(el) === 'SPAN' && inCell(el));
}

// A hidden row stays, marked: a cell merged over it counts it (tableGrid()).
function dropWhatIsNotContent(node) {
  Array.prototype.slice.call(node.childNodes).forEach(function (n) {
    if (n.nodeType === 3) return;
    if (n.nodeType !== 1 || NOT_CONTENT.test(tagOf(n))) { node.removeChild(n); return; }
    if (isHiddenNode(n)) {
      if (tagOf(n) !== 'TR') { node.removeChild(n); return; }
      n.setAttribute('data-md2doc-hidden', '');
    }
    dropWhatIsNotContent(n);
  });
}

// Bold, italic and strike as this element leaves them for its text. CSS weight
// does not count in a heading or a header cell, which are drawn bold anyway.
function marksUnder(el, on, inHeading) {
  var kind = MARK_TAG[tagOf(el)];
  var st = { b: on.b || kind === 'b', i: on.i || kind === 'i', s: on.s || kind === 's' };
  var weight = styleOf(el, 'font-weight');
  if (/^(normal|lighter|[1-5]\d\d)$/.test(weight)) st.b = false;
  else if (/^(bold|bolder|[6-9]\d\d)$/.test(weight) && !inHeading) st.b = true;
  var slant = styleOf(el, 'font-style');
  if (slant === 'normal') st.i = false;
  else if (/^(italic|oblique)/.test(slant)) st.i = true;
  var line = styleOf(el, 'text-decoration') + ' ' + styleOf(el, 'text-decoration-line');
  if (/line-through/.test(line)) st.s = true;
  else if (kind === 's' && /none/.test(line)) st.s = on.s;
  return st;
}

// Asked again at every level of a deep nest, so each answer is kept. It stays
// true to the tree: nothing below moves a block into or out of an inline.
var blockHolders = new WeakMap();
function holdsBlock(el) {
  var known = blockHolders.get(el);
  if (known !== undefined) return known;
  known = false;
  for (var c = el.firstChild; c && !known; c = c.nextSibling) {
    known = c.nodeType === 1 && (BLOCK_TAG.test(tagOf(c)) || holdsBlock(c));
  }
  blockHolders.set(el, known);
  return known;
}

// Tags alone say it all in most HTML, and then nothing is rewritten: CSS that
// gives or takes a mark, a mark around blocks (Google Docs puts the whole copy
// in one <b>), a mark inside code (asterisks there are text) and two alike
// side by side (`**a****b**` is not bold) are what needs it.
function marksNeedRewrite(root) {
  var els = root.getElementsByTagName('*');
  for (var i = 0; i < els.length; i += 1) {
    var el = els[i];
    if (/font-weight|font-style|line-through/i.test(el.getAttribute('style') || '')) return true;
    var kind = MARK_TAG[tagOf(el)];
    if (!kind) continue;
    if (holdsBlock(el)) return true;
    var next = el.nextSibling;
    if (next && MARK_TAG[tagOf(next)] === kind && el.textContent.trim() && next.textContent.trim()) return true;
    for (var p = el.parentNode; p && p !== root; p = p.parentNode) if (/^(CODE|PRE)$/.test(tagOf(p))) return true;
  }
  return false;
}

// The first row of a table is its header here, whatever it was there.
function isFirstRow(el) {
  if (tagOf(el) !== 'TR') return false;
  for (var n = el; n && tagOf(n) !== 'TABLE'; n = n.parentNode) {
    for (var p = n.previousSibling; p; p = p.previousSibling) if (p.nodeType === 1) return false;
  }
  return true;
}

// Reads every text's marks, takes the mark tags out, and writes them back
// around the longest runs that share one, inside each block.
function rewriteMarks(root) {
  var doc = root.ownerDocument;
  var states = new Map();
  var tags = [];
  (function read(el, on, inHeading, inCode) {
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { states.set(c, on); continue; }
      var name = tagOf(c);
      if (MARK_TAG[name]) tags.push(c);
      read(c, inCode ? on : name === 'PRE' ? { b: false, i: false, s: false } : marksUnder(c, on, inHeading),
        inHeading || /^(H[1-6]|TH)$/.test(name) || isFirstRow(c), inCode || name === 'CODE' || name === 'PRE');
    }
  })(root, { b: false, i: false, s: false }, false, false);
  tags.forEach(function (el) {
    while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
    el.parentNode.removeChild(el);
  });
  // true: all of its text has the mark; false: some has not; null: no text in it.
  function wears(node, mark) {
    if (node.nodeType === 3) return /\S/.test(node.data) ? states.get(node)[mark] : null;
    if (node.nodeType === 1 && (BLOCK_TAG.test(tagOf(node)) || holdsBlock(node))) return false;
    var all = null;
    for (var c = node.firstChild; c; c = c.nextSibling) {
      var one = wears(c, mark);
      if (one === false) return false;
      if (one) all = true;
    }
    return all;
  }
  (function write(el, left) {
    if (/^(CODE|PRE)$/.test(tagOf(el))) return;
    left.forEach(function (m) {
      var kids = Array.prototype.slice.call(el.childNodes);
      for (var i = 0; i < kids.length; i += 1) {
        if (MARK_TAG[tagOf(kids[i])] === m[0] || wears(kids[i], m[0]) !== true) continue;
        var last = i;
        for (var j = i + 1; j < kids.length; j += 1) {
          var one = wears(kids[j], m[0]);
          if (one === false) break;
          if (one) last = j;
        }
        var mark = doc.createElement(m[1]);
        el.insertBefore(mark, kids[i]);
        for (; i <= last; i += 1) mark.appendChild(kids[i]);
        i = last;
      }
    });
    Array.prototype.slice.call(el.childNodes).forEach(function (c) {
      if (c.nodeType !== 1) return;
      var kind = MARK_TAG[tagOf(c)];
      write(c, kind ? left.filter(function (m) { return m[0] !== kind; }) : left);
    });
  })(root, MARKS);
}

// Word writes a list as paragraphs, each with its level in `mso-list` and its
// bullet or number as text in an `mso-list:Ignore` span (a Wingdings bullet
// reads `l` or `§`). A numbered heading keeps its number. In a table cell,
// which holds no list, and in a paragraph that is nothing else, the number is
// the text.
var WORD_LIST = /^l\d+ level(\d+)\b/;
function wordListsToLists(root) {
  var doc = root.ownerDocument;
  var open = []; // the lists being filled, outermost first: { level, el }
  Array.prototype.slice.call(root.getElementsByTagName('p')).forEach(function (p) {
    var m = WORD_LIST.exec(styleOf(p, 'mso-list'));
    if (!m) return;
    var level = Number(m[1]);
    var label = Array.prototype.filter.call(p.getElementsByTagName('span'),
      function (x) { return styleOf(x, 'mso-list') === 'ignore'; })[0];
    var mark = label ? label.textContent.replace(/\s+/g, '') : '';
    var numbered = /\d|[.)、）]$/.test(mark);
    var number = Number((/(\d+)\D*$/.exec(mark) || [])[1]);
    var bare = numbered && p.textContent.replace(/\s+/g, '') === mark;
    if (label && (bare || inCell(p))) {
      label.textContent = (numbered ? mark : '\u2022') + (bare ? '' : ' ');
      return;
    }
    if (label) label.parentNode.removeChild(label);
    var before = p.previousSibling;
    while (before && before.nodeType === 3 && !before.data.trim()) before = before.previousSibling;
    if (!open.length || before !== open[0].el) open = [];
    while (open.length && open[open.length - 1].level > level) {
      if (open.length === 1) { open[0].level = level; break; }
      open.pop();
    }
    var top = open[open.length - 1];
    var name = numbered ? 'ol' : 'ul';
    if (top && top.level === level && tagOf(top.el) !== name.toUpperCase()) { open.pop(); top = open[open.length - 1]; }
    if (!top || top.level < level) {
      var list = doc.createElement(name);
      if (numbered && number > 1) list.setAttribute('start', String(number));
      if (top) top.el.lastChild.appendChild(list);
      else p.parentNode.insertBefore(list, p);
      top = { level: level, el: list };
      open.push(top);
    }
    var li = doc.createElement('li');
    while (p.firstChild) li.appendChild(p.firstChild);
    top.el.appendChild(li);
    p.parentNode.removeChild(p);
  });
}

// Google Docs writes a nested list beside its item, not in it.
function nestLists(root) {
  ['ul', 'ol'].forEach(function (name) {
    Array.prototype.slice.call(root.getElementsByTagName(name)).forEach(function (list) {
      if (!/^(UL|OL)$/.test(tagOf(list.parentNode))) return;
      var item = list.previousSibling;
      while (item && item.nodeType !== 1) item = item.previousSibling;
      if (item && tagOf(item) === 'LI') item.appendChild(list);
    });
  });
}

// Google Docs writes an empty paragraph as a <br> between blocks, which would
// land as two blank rows. Word's empty paragraph is dropped by turndown too.
function dropLoneBreaks(root) {
  function atBlock(br, dir) {
    var n = br[dir];
    while (n && (n.nodeType === 3 ? !n.data.trim() : tagOf(n) === 'BR')) n = n[dir];
    return n ? (n.nodeType === 1 && (BLOCK_TAG.test(tagOf(n)) || holdsBlock(n)) ? 2 : 0) : 1;
  }
  Array.prototype.slice.call(root.getElementsByTagName('br')).forEach(function (br) {
    var a = atBlock(br, 'previousSibling');
    var b = atBlock(br, 'nextSibling');
    if (a && b && a + b > 2) br.parentNode.removeChild(br);
  });
}

// Google Docs writes every list item's text as a paragraph, which Markdown
// writes with an empty line between the items; its lists have none.
function tightenDocsLists(root) {
  var all = root.getElementsByTagName('*');
  if (!Array.prototype.some.call(all, function (e) { return /^docs-internal-guid/.test(e.getAttribute('id') || ''); })) return;
  Array.prototype.slice.call(root.getElementsByTagName('li')).forEach(function (li) {
    var paras = Array.prototype.filter.call(li.childNodes, function (n) { return tagOf(n) === 'P'; });
    if (paras.length !== 1) return;
    while (paras[0].firstChild) li.insertBefore(paras[0].firstChild, paras[0]);
    li.removeChild(paras[0]);
  });
}

// Code copied out of a program that marks it by its looks only: VS Code writes
// a <div> in a fixed-width font that keeps white space, with a <div> for each
// line and a <br> for an empty one; JetBrains and web pages a <pre> with no
// <code> in it. Each becomes the <pre><code> a page's code block is.
function holdsLink(el) {
  return Array.prototype.some.call(el.getElementsByTagName('a'), function (a) { return !!a.getAttribute('href'); });
}
function isDrawnCode(el) {
  if (inCell(el)) return false;
  // A linked line is a line with a link, whatever it is set in.
  if (holdsLink(el) && (tagOf(el) === 'DIV' || codeLines(el).length < 2)) return false;
  if (tagOf(el) === 'PRE') return el.getElementsByTagName('code').length === 0;
  return /^pre/.test(styleOf(el, 'white-space')) && /monospace|consolas|courier|menlo|monaco/.test(styleOf(el, 'font-family'));
}
function codeLines(el) {
  var lines = [];
  var open = null; // the line being read, null between two lines
  function end() { lines.push(open || ''); open = null; }
  (function read(node) {
    var rows = Array.prototype.some.call(node.childNodes, function (c) { return tagOf(c) === 'DIV'; });
    for (var c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        if (rows && !c.data.trim()) continue;
        c.data.replace(/\u00a0/g, ' ').split(/\r\n?|\n/).forEach(function (t, i) {
          if (i) end();
          if (t) open = (open || '') + t;
        });
      } else if (tagOf(c) === 'BR') end();
      else if (tagOf(c) === 'DIV') {
        if (open !== null) end();
        read(c);
        if (open !== null) end();
      } else read(c);
    }
  })(el);
  if (open !== null) end();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  while (lines.length && !lines[0].trim()) lines.shift();
  return lines;
}
function drawnCodeToPre(root) {
  var found = ['div', 'pre'].reduce(function (all, name) {
    return all.concat(Array.prototype.filter.call(root.getElementsByTagName(name), isDrawnCode));
  }, []);
  found.forEach(function (el) {
    for (var p = el.parentNode; p; p = p.parentNode) if (found.indexOf(p) !== -1) return;
    var lines = codeLines(el);
    if (!lines.length) return;
    var pre = root.ownerDocument.createElement('pre');
    pre.appendChild(root.ownerDocument.createElement('code')).textContent = lines.join('\n');
    el.parentNode.replaceChild(pre, el);
  });
}

// The one cell of a copy that is one cell of words, or null.
function loneCell(body) {
  var own = Array.prototype.filter.call(body.childNodes, function (n) { return n.nodeType === 1 || n.data.trim(); });
  if (own.length !== 1 || tagOf(own[0]) !== 'TABLE') return null;
  var rows = collectRows(own[0]);
  var cells = rows.length === 1 ? Array.prototype.filter.call(rows[0].childNodes, function (n) { return /^(TD|TH)$/.test(tagOf(n)); }) : [];
  return cells.length !== 1 || holdsBlock(cells[0]) || cells[0].getElementsByTagName('img').length ? null : cells[0];
}
// Its content as HTML when it has a link, a mark or code in it, else null: the
// words alone would lose them.
function loneInline(html) {
  if (!html) return null;
  var body = parseHtml(html).body;
  dropWhatIsNotContent(body);
  var cell = loneCell(body);
  if (!cell) return null;
  var as = body.ownerDocument.createElement('div');
  as.setAttribute('style', cell.getAttribute('style') || '');
  while (cell.firstChild) as.appendChild(cell.firstChild);
  while (body.firstChild) body.removeChild(body.firstChild);
  body.appendChild(as);
  if (marksNeedRewrite(body)) rewriteMarks(body);
  var more = holdsLink(as) || Array.prototype.some.call(as.getElementsByTagName('*'), function (el) {
    return (MARK_TAG[tagOf(el)] || /^(CODE|SUB|SUP)$/.test(tagOf(el))) && el.textContent.trim();
  });
  return more ? as.innerHTML.trim() : null;
}

// The HTML of a copy that is words of one paragraph with their marks and links,
// to put in place of words in a sentence, or null when it holds any other block,
// a second paragraph or a picture from elsewhere.
// `headingToo`: one heading alone is its words.
function lineHtml(html, headingToo) {
  if (!html) return null;
  var body = contentOf(String(html));
  var at = body;
  for (;;) {
    var own = Array.prototype.filter.call(at.childNodes, function (n) { return n.nodeType === 1 || (n.nodeType === 3 && n.data.trim()); });
    if (own.length !== 1 || !(headingToo ? /^(P|DIV|SECTION|ARTICLE|H[1-6])$/ : /^(P|DIV|SECTION|ARTICLE)$/).test(tagOf(own[0]))) break;
    at = own[0];
  }
  return wordsOf(at);
}
function wordsOf(at) {
  var other = Array.prototype.some.call(at.getElementsByTagName('*'), function (el) {
    return BLOCK_TAG.test(tagOf(el)) || /^(TABLE|SVG|VIDEO|IFRAME|INPUT)$/.test(tagOf(el)) ||
      (tagOf(el) === 'IMG' && !el.getAttribute('data-md2doc-img'));
  });
  return other || !at.textContent.trim() ? null : at.innerHTML.trim();
}

// The blocks of a copy in order, `{ line, html }`: `line` as lineHtml() gives it where the
// block is a paragraph, else null. null when text stands between them.
function blocksHtml(html) {
  var out = [];
  var loose = false;
  (function read(at) {
    Array.prototype.forEach.call(at.childNodes, function (n) {
      if (n.nodeType === 3) { loose = loose || !!n.data.trim(); return; }
      if (n.nodeType !== 1 || tagOf(n) === 'BR') return;
      if (!BLOCK_TAG.test(tagOf(n))) { loose = loose || !!n.textContent.trim() || tagOf(n) === 'IMG'; return; }
      var plain = /^(P|DIV|SECTION|ARTICLE)$/.test(tagOf(n));
      var line = plain ? wordsOf(n) : null;
      if (plain && line === null && Array.prototype.some.call(n.children, function (c) { return BLOCK_TAG.test(tagOf(c)); })) { read(n); return; }
      if (line !== null || !plain || n.getElementsByTagName('img').length) out.push({ line: line, html: n.outerHTML });
    });
  })(contentOf(String(html)));
  return loose ? null : out;
}

// A copy's words for a table's cell, which holds lines and no blocks: each block a
// line (`<br>`), with its marks, links and scripts. null when it has none of those (its
// plain text does), or holds code lines or a table, which are taken as text.
function cellHtml(html) {
  if (!html) return null;
  var body = contentOf(String(html));
  var all = Array.prototype.slice.call(body.getElementsByTagName('*'));
  if (all.some(function (el) { return /^(PRE|TABLE)$/.test(tagOf(el)); })) return null;
  if (!all.some(function (el) {
    return (MARK_TAG[tagOf(el)] || /^(CODE|SUB|SUP)$/.test(tagOf(el)) || (tagOf(el) === 'A' && el.getAttribute('href')) || el.getAttribute('data-md2doc-math')) && el.textContent.trim();
  })) return null;
  var edge = function (el) {
    var mark = body.ownerDocument.createElement('br');
    mark.setAttribute('class', tagOf(el) === 'P' ? 'para' : 'line');
    return mark;
  };
  all.filter(function (el) { return BLOCK_TAG.test(tagOf(el)); }).reverse().forEach(function (el) {
    var parent = el.parentNode;
    parent.insertBefore(edge(el), el);
    while (el.firstChild) parent.insertBefore(el.firstChild, el);
    parent.replaceChild(edge(el), el);
  });
  // Between two lines: one break, an empty line where a paragraph or two breaks of
  // its own made one; none around them all.
  Array.prototype.slice.call(body.childNodes).forEach(function (n) {
    if (n.nodeType === 3 && !n.data.trim() && [n.previousSibling, n.nextSibling].some(function (x) { return !x || tagOf(x) === 'BR'; })) body.removeChild(n);
  });
  var run = [];
  var begun = false;
  Array.prototype.slice.call(body.childNodes).concat([null]).forEach(function (n) {
    if (n && tagOf(n) === 'BR') { run.push(n.getAttribute('class') || 'own'); body.removeChild(n); return; }
    var said = function (name) { return run.filter(function (r) { return r === name; }).length; };
    var keep = !n || !begun || !run.length ? 0 : Math.max(1, said('para') > 1 ? 2 : 1, Math.min(2, said('own')));
    for (; keep; keep -= 1) body.insertBefore(body.ownerDocument.createElement('br'), n);
    run = [];
    begun = true;
  });
  return body.innerHTML.trim();
}

// The words of a copy that is one thing to put in a sentence: one cell of a
// spreadsheet, or one line out of a code editor. null for any other copy.
function loneText(html) {
  var body = parseHtml(html).body;
  dropWhatIsNotContent(body);
  var own = Array.prototype.filter.call(body.childNodes, function (n) { return n.nodeType === 1 || n.data.trim(); });
  if (own.length !== 1 || own[0].nodeType !== 1) return null;
  if (tagOf(own[0]) === 'TABLE') {
    var cell = loneCell(body);
    return cell && shownText(cell);
  }
  if (!/^(DIV|PRE)$/.test(tagOf(own[0])) || !isDrawnCode(own[0])) return null;
  var lines = codeLines(own[0]);
  return lines.length === 1 ? lines[0].trim() : null;
}
function shownText(node) {
  var out = '';
  (function read(n) {
    for (var c = n.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) out += c.data.replace(/[ \t\r\n]+/g, ' ');
      else if (tagOf(c) === 'BR') out += '\n';
      else read(c);
    }
  })(node);
  return out.split('\n').map(function (l) { return l.trim(); }).join('\n').trim();
}

function contentOf(html) {
  var body = parseHtml(html).body;
  dropWhatIsNotContent(body);
  drawnCodeToPre(body);
  wordListsToLists(body);
  nestLists(body);
  tightenDocsLists(body);
  dropLoneBreaks(body);
  if (marksNeedRewrite(body)) rewriteMarks(body);
  return body;
}

// The first table of an HTML payload as rows of text (a paste into a table's
// cells), or null.
function htmlTableGrid(html, cellText) {
  var table = contentOf(String(html)).getElementsByTagName('table')[0];
  return table ? tableGrid(collectRows(table), cellText).map(function (r) { return Array.from(r.cells); }) : null;
}

// Is this Markdown one picture and nothing else? `![x](a b.png "t")` in every
// spelling, or an <img> tag that runs nothing. A picture written by a reference
// (`![x][r]`) is one only in a document that says where it points (`lines`).
var ONE_PICTURE = (function () {
  var word = '(?:\\\\[^\\r\\n]|[^\\\\\\[\\]\\r\\n])';
  var alt = '!\\[((?:' + word + '|\\[' + word + '*\\])*)\\]';
  var bare = '(?:\\\\[^\\r\\n]|[^\\s()<>\\\\])';
  var dest = '(?:<(?:\\\\[^\\r\\n]|[^<>\\\\\\r\\n])*>|(?:' + bare + '|\\(' + bare + '*\\))+)';
  var title = '(?:"(?:\\\\[^\\r\\n]|[^"\\\\\\r\\n])*"|\'(?:\\\\[^\\r\\n]|[^\'\\\\\\r\\n])*\'|\\((?:\\\\[^\\r\\n]|[^()\\\\\\r\\n])*\\))';
  return {
    inline: new RegExp('^' + alt + '\\([ \\t]*' + dest + '(?:[ \\t]+' + title + ')?[ \\t]*\\)$'),
    ref: new RegExp('^' + alt + '(?:\\[(' + word + '*)\\])?$'),
  };
})();
function isOnePicture(raw, lines) {
  if (/^<img\s[^<>\r\n]*>$/i.test(raw)) return !/[\s"'\/]on\w+\s*=|(?:javascript|vbscript)\s*:/i.test(raw);
  if (/^!\[/.test(raw) && ONE_PICTURE.inline.test(raw)) return !!pictureToken(raw);
  var ref = ONE_PICTURE.ref.exec(raw);
  if (!ref || !pictureToken(raw + '\n\n[' + (ref[2] || ref[1]) + ']: x')) return false;
  if (!lines) return true;
  var name = function (s) { return s.trim().replace(/\s+/g, ' ').toLowerCase(); };
  var want = name(ref[2] || ref[1]);
  return lines.some(function (l) {
    var def = /^(?: {0,3}|[ \t]*>[ \t>]*)\[((?:\\.|[^\[\]\\])+)\]:/.exec(l);
    return !!def && name(def[1]) === want;
  });
}
// What marked reads `md` as, when that is one picture and nothing else.
function pictureToken(md) {
  var root = typeof self !== 'undefined' ? self : this;
  var lib = typeof require === 'function' ? require('marked') : root && root.marked;
  if (!lib) return null;
  var blocks = lib.lexer(md).filter(function (t) { return t.type !== 'space'; });
  var inner = blocks.length === 1 && blocks[0].type === 'paragraph' ? blocks[0].tokens : [];
  return inner.length === 1 && inner[0].type === 'image' ? inner[0] : null;
}
// A picture whose Markdown came with a clipboard nobody vouches for: written anew
// from what it says (a path, words, a title), or null. A picture by reference
// points into the document it came from.
function pictureAnew(raw) {
  var t = ONE_PICTURE.inline.test(raw) ? pictureToken(raw) : null;
  if (!t || !safeSrc(t.href)) return null;
  var plain = function (s) { return String(s || '').replace(/&(amp|lt|gt|quot|#39);/g, function (m, n) { return { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[n]; }).replace(/[\r\n]+/g, ' '); };
  var alt = plain(t.text);
  var title = plain(t.title);
  var out = '![' + alt.replace(/[\\\[\]<>&`*_~$!]/g, '\\$&') + '](<' + plain(t.href).replace(/[\\<>]/g, '\\$&') + '>' +
    (title ? ' "' + title.replace(/[\\"<>&]/g, '\\$&') + '"' : '') + ')';
  return pictureToken(out) ? { md: out.replace(/\]\(<([^\s()<>\\]+)>/, ']($1'), alt: alt, title: title } : null;
}
function safeSrc(src) { return /^(?:data:image\/|https?:|[^:\/?#]*(?:[\/?#]|$))/i.test(src); }

function isOwnCopy(html, key) {
  var said = /<[^>]*\sdata-md2doc-key="([^"]*)"/.exec(html);
  return !!key && !!said && said[1] === key;
}

// Markdown a clipboard says was copied from blocks, when nobody vouches for it:
// taken only when nothing in it is HTML and every address is an ordinary one.
function isTameMarkdown(md) {
  var root = typeof self !== 'undefined' ? self : this;
  var lib = typeof require === 'function' ? require('marked') : root && root.marked;
  // Read in another order (a `$` before a backtick), text could turn into any of these.
  var tame = !!lib && !/<[a-z\/!?]|&#?\w+;|\b(?:javascript|vbscript|data)\s*:/i.test(md);
  if (tame) lib.walkTokens(lib.lexer(md), function (t) {
    if (t.type === 'html') tame = false;
    if ((t.type === 'link' || t.type === 'image') && !(/^(?:mailto|tel):/i.test(t.href) || safeSrc(t.href))) tame = false;
  });
  return tame;
}

function htmlToMarkdown(html, lines) {
  var TurndownService = getTurndownService();
  var service = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '*'
  });
  // v3.17.8 D3: turndown's escape() covers Markdown punctuation only, so
  // pasted TEXT that spells HTML came back as markup: `<b>x</b>` turned bold,
  // `<!-- c -->` vanished, `&amp;` showed as `&`. A `<` that could open a tag,
  // a comment or an autolink is written `&lt;`, and an `&` shaped like a
  // character reference is written `\&` -- the spellings inline-md.js's
  // escapeText() gives typed text. A bare `<` (`1 < 2`) or `&` (`AT&T`) is
  // already shown as typed and stays bare. Code is not escaped by turndown
  // at all, and needs none: a code span is literal.
  var baseEscape = service.escape;
  service.escape = function (s) {
    return baseEscape.call(this, s)
      .replace(/&(?=#?\w+;)/g, '\\&')
      .replace(/<(?=[A-Za-z\/!?])/g, '&lt;');
  };
  addListItemRule(service);
  addStrikethroughRule(service);
  addScriptRule(service);
  addFlankingEmphasisRules(service);
  addTableRules(service);
  addUnspellableCellCodeRule(service);
  // A heading is one line: a line break in it is written `<br>`, as the page writes one.
  service.addRule('headingOnOneLine', {
    filter: ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'],
    replacement: function (content, node) {
      return '\n\n' + '#'.repeat(Number(tagOf(node).charAt(1))) + ' ' +
        content.trim().replace(/ {2,}\n\s*/g, '<br>').replace(/\s*\n\s*/g, ' ') + '\n\n';
    }
  });
  // A picture copied out of a table cell of the edit page names its own source
  // (the picture shown is an embedded copy of the file).
  service.addRule('ownPicture', {
    filter: function (node) { return tagOf(node) === 'IMG' && isOnePicture(node.getAttribute('data-md2doc-img') || '', lines || []); },
    replacement: function (content, node) { return node.getAttribute('data-md2doc-img'); }
  });
  var md = html == null || html === '' ? '' : service.turndown(contentOf(String(html)));
  return md.indexOf('\n') === -1 ? md.replace(/^ +/, '') : md;
}

// --- clipboard payload selection --------------------------------------------
//
// Pure decision logic, no DOM/ClipboardEvent access here -- the caller
// (client.js, a later track) reads the real `ClipboardEvent#clipboardData`
// / `navigator.clipboard.read()` result into this plain
// { 'mime/type': string | Blob } shape and hands it in.
//
// Fix-round-1 (2026-09-03), ruling on the priority order: `plainOnly`
// (Ctrl+Shift+V, an explicit "give me text" gesture) wins over an image
// whenever the clipboard carries ANY text flavour (`text/plain` OR
// `text/html`) -- honour the gesture whenever there is text to honour it
// with. Fall through to the image only when there is no text flavour at
// all, since there is then no text to honour the gesture with.
//
// Fix-round-2 (2026-09-03), ruling extended to the default (non-plainOnly)
// path: `text/html` now beats an image when both are present. Round 1 left
// an unconditional image-first rule there. But a `text/html` clipboard is a
// rich-text copy (Word / a browser / Confluence), and those sources
// routinely put a bitmap of the SAME content alongside the HTML -- with
// image-first, the headline case this track exists for (paste from Word,
// get markdown) instead landed a screenshot of the Word content, which is
// worse than the plain-text behavior it was meant to replace. `text/html`
// -> `<img src="...">` converts losslessly to `![](...)`, keeping a remote
// URL instead of re-uploading a copy of it. A screenshot from a snipping
// tool carries no `text/html` at all, so it is unaffected and still takes
// the image branch (reaching the asset endpoint, a later track's concern,
// not this module's).
// `lines`: the document the paste goes into.
// `key`: what this page puts on its own copies (data-md2doc-key). Without it the
// Markdown a clipboard carries is anybody's.
function pickPayload(clipboardItems, plainOnly, lines, key) {
  var items = clipboardItems || {};

  // 'file' sits beside the image/* keys: a .drawio carries no MIME, so the
  // client keys it there rather than inventing one. The payload kind stays
  // 'image' because its only consumer is the upload path, which asks nothing
  // about the bytes -- /api/asset decides what may actually be written.
  var imageKey = null;
  for (var k in items) {
    if (Object.prototype.hasOwnProperty.call(items, k) &&
        (k.indexOf('image/') === 0 || k === 'file') && items[k] != null) {
      imageKey = k;
      break;
    }
  }

  var html = items['text/html'];
  var text = items['text/plain'];
  var hasText = (typeof text === 'string' && text !== '') || (typeof html === 'string' && html !== '');

  if (plainOnly) {
    if (hasText) return { kind: 'text', value: typeof text === 'string' ? text : '' };
    if (imageKey) return { kind: 'image', blob: items[imageKey] };
    return { kind: 'text', value: '' };
  }

  if (typeof html === 'string' && html !== '') {
    // v3.18.7 F1: blocks copied in the editor carry their own source lines.
    var own = /data-md2doc-source="([^"]*)"/.exec(html);
    if (own) {
      try {
        var source = decodeURIComponent(own[1]);
        if (isOwnCopy(html, key) || isTameMarkdown(source)) return { kind: 'markdown', value: source };
      } catch (err) { /* not ours after all */ }
    }
    var inline = loneInline(html);
    if (inline !== null) return { kind: 'inline', value: inline };
    var lone = loneText(html);
    if (lone !== null) return { kind: 'text', value: lone };
    return { kind: 'markdown', value: htmlToMarkdown(html, lines) };
  }

  if (imageKey) return { kind: 'image', blob: items[imageKey] };

  // v3.24.0: a plain-text-only payload that is unmistakably Markdown (or a
  // spreadsheet's tab-separated rows) lands as blocks, like a rich copy does.
  // Everything else stays the plain text it always was.
  if (typeof text === 'string') {
    var md = plainTextAsMarkdown(text);
    if (md !== null) return { kind: 'markdown', value: md };
  }

  return { kind: 'text', value: typeof text === 'string' ? text : '' };
}

// --- plain text that is Markdown (v3.24.0) ----------------------------------
//
// A copy out of a terminal, a text editor or a chat carries text/plain only,
// and it used to land as text at the caret whatever it held: a pasted README
// section became one paragraph of literal `## ` and `- `. This decides, from
// the text alone, whether it is Markdown blocks, and the answer is narrow on
// purpose: prose must never turn into structure behind the user's back. It
// takes a payload of two or more non-blank lines only (a single line keeps
// landing at the caret), and only when it holds at least one of:
//
//   * an ATX heading (`#`..`######`, a space, text) whose next line is blank,
//     another heading, the end, or the start of a list / fence / quote --
//     a shell script's `# comment` is followed by a command and stays text;
//   * a fenced code block, its opening ``` / ~~~ closed by a matching fence;
//   * a GFM table: a `|` row directly followed by a delimiter row
//     (`|---|:--:|`);
//   * two or more consecutive list items (`-`, `*`, `+`, `1.`, `1)` and a
//     space, `- [ ]` included) -- one line starting with a dash is prose;
//   * two or more consecutive `> ` quote lines.
//
// Tab-separated rows (a spreadsheet copy: two or more lines, every non-blank
// line holding the same number of tabs, at least one) become a GFM table,
// the first row its header. A `|` in a cell is written `\|`, a backslash
// before it doubled.
var MD_HEADING = /^ {0,3}#{1,6}[ \t]+\S/;
var MD_FENCE = /^ {0,3}(`{3,}|~{3,})/;
var MD_LIST = /^ {0,3}(?:[-*+]|\d{1,9}[.)])[ \t]+\S/;
var MD_QUOTE = /^ {0,3}>[ \t]?\S/;
var MD_TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

function tsvAsTable(lines) {
  var rows = lines.filter(function (l) { return l.trim() !== ''; });
  if (rows.length < 2) return null;
  var cols = rows[0].split('\t').length;
  if (cols < 2) return null;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].split('\t').length !== cols) return null;
  }
  // Only the separators between rows may be blank: a blank line inside
  // the rows is a paragraph break, not a spreadsheet.
  var first = lines.indexOf(rows[0]);
  var last = lines.lastIndexOf(rows[rows.length - 1]);
  for (var k = first; k <= last; k++) if (lines[k].trim() === '') return null;
  function cell(c) {
    return c.trim().replace(/\\(?=\|)/g, '\\\\').replace(/\|/g, '\\|');
  }
  function row(r) { return '| ' + r.split('\t').map(cell).join(' | ') + ' |'; }
  var out = [row(rows[0]), '|' + new Array(cols + 1).join(' --- |')];
  for (var j = 1; j < rows.length; j++) out.push(row(rows[j]));
  return out.join('\n');
}

function looksLikeMarkdownBlocks(lines) {
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i];
    var next = i + 1 < lines.length ? lines[i + 1] : '';
    if (MD_HEADING.test(line) &&
        (next.trim() === '' || MD_HEADING.test(next) || MD_LIST.test(next) ||
         MD_FENCE.test(next) || MD_QUOTE.test(next))) return true;
    var fence = MD_FENCE.exec(line);
    if (fence) {
      var ch = fence[1].charAt(0);
      var len = fence[1].length;
      for (var j = i + 1; j < lines.length; j++) {
        var close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(lines[j]);
        if (close && close[1].charAt(0) === ch && close[1].length >= len) return true;
      }
    }
    // Both lines carry a `|`: a bare `---` under a line is a setext heading
    // or a rule, and prose over it stays prose.
    if (line.indexOf('|') !== -1 && next.indexOf('|') !== -1 && MD_TABLE_DELIM.test(next)) return true;
    if (MD_LIST.test(line) && MD_LIST.test(next)) return true;
    if (MD_QUOTE.test(line) && MD_QUOTE.test(next)) return true;
  }
  return false;
}

// The Markdown a text/plain payload stands for, or null when it is plain text.
function plainTextAsMarkdown(text) {
  var src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  var lines = src.split('\n');
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  while (lines.length && lines[0].trim() === '') lines.shift();
  var nonBlank = lines.filter(function (l) { return l.trim() !== ''; }).length;
  if (nonBlank < 2) return null;
  if (lines.every(function (l) { return l.trim() === '' || l.indexOf('\t') !== -1; })) {
    var table = tsvAsTable(lines);
    if (table !== null) return table;
  }
  return looksLikeMarkdownBlocks(lines) ? lines.join('\n') : null;
}

return { isOnePicture: isOnePicture, pictureAnew: pictureAnew, isOwnCopy: isOwnCopy, safeSrc: safeSrc, loneInline: loneInline, lineHtml: lineHtml, blocksHtml: blocksHtml, cellHtml: cellHtml, htmlToMarkdown: htmlToMarkdown, htmlTableGrid: htmlTableGrid, pickPayload: pickPayload, plainTextAsMarkdown: plainTextAsMarkdown };
});
