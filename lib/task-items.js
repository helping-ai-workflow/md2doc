'use strict';
// v3.15.0 B2 fix round 1 (R56): an EMPTY to-do item at the token level.
//
// marked reads `[ ]` / `[x]` as a checkbox only when a space follows it, and
// it trims an item's trailing whitespace first when the item is the last one
// of a NESTED list: `- a\n  - [ ] \n` (end of file, or a paragraph next) lexes
// the child as a plain item whose text is "[ ]" (measured, marked 14.1.4).
// The editor writes exactly that shape for a new empty to-do (Enter at the end
// of a nested last to-do), and no byte form of an empty nested task survives
// marked without visible content. So the READING side decides: a list item
// whose whole text is `[ ]`, `[x]` or `[X]` and that marked did not already
// read as a task is an empty to-do, checked accordingly.
//
// One place for both readers: this module installs the rule on marked's own
// `list` tokenizer, so every marked.lexer() / marked.parse() in the process —
// the reader renderer (lib/md2doc.js) and the editor's block map
// (lib/editor/blockmap.js), which both require this file — sees the same
// token. An escaped box (`- \[ \]`, what the editor writes for that text in a
// plain item) is text and stays text. Other renderers (GitHub) still show a
// literal "[ ]" for such an item; that is what the file says.
const { marked } = require('marked');

const EMPTY_BOX = /^\[([ xX])\]$/;

function normalizeListToken(listToken) {
  if (!listToken || !Array.isArray(listToken.items)) return listToken;
  listToken.items.forEach((item) => {
    if (!item || item.task) return;
    const m = EMPTY_BOX.exec(String(item.text || '').trim());
    if (!m) return;
    item.task = true;
    item.checked = m[1] !== ' ';
    item.text = '';
    item.tokens = [];
  });
  return listToken;
}

// ── A closing tag right below a list ─────────────────────────────────────
//
//   <details>
//
//   - one
//   - two
//   </details>
//
// CommonMark ends the list there: a block-level closing tag starts an HTML
// block, and an HTML block may interrupt a paragraph. marked's list rule knows
// that of opening tags only and reads the closing one as more text of `two`,
// so on the edit page the item owned the line and 刪除, 建立副本 and 下移 took it
// along. The list is read again without that line; the browser builds the same
// page from both readings (the tag closes the element either way).
//
// Only at the end of a list of the document itself: no blank line and no other
// item below the tag, and not when the list opened that element, when the tag
// stands in a fence or a comment, or inside a quote.
const CLOSER = /^ {0,3}<\/(address|article|aside|blockquote|center|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|header|main|nav|section|summary|table)[ \t]*>/i;
const ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const FENCE = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)*(`{3,}|~{3,})(.*)$/;

// The length of `raw` in front of that closing tag, or -1.
function closerBelowList(raw) {
  if (raw.indexOf('</') < 0) return -1;
  const lines = raw.split('\n');
  let last = lines.length - 1;
  while (last > 0 && !lines[last].trim()) last--;
  let from = last;
  while (from > 0 && lines[from].trim() && !ITEM.test(lines[from])) from--;
  let fence = null;
  let at = 0;
  for (let i = 0; i <= last; i++) {
    const f = FENCE.exec(lines[i]);
    if (fence) {
      if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) fence = null;
    } else if (f && !(f[1][0] === '`' && f[2].includes('`'))) {
      fence = f[1];
    } else if (i > from && lines[i - 1].trim()) {
      const tag = CLOSER.exec(lines[i]);
      if (tag && !openIn(raw.slice(0, at), tag[1])) return at;
    }
    at += lines[i].length + 1;
  }
  return -1;
}
// Whether `text` leaves a <name> (or a comment) open.
function openIn(text, name) {
  const seen = text.replace(/<!--[\s\S]*?-->/g, '').replace(/(`+)(?!`)[^`]*?\1(?!`)/g, '');
  if (seen.includes('<!--')) return true;
  let open = 0;
  for (const m of seen.matchAll(new RegExp('<(/?)' + name + '(?=[\\s/>])', 'gi'))) open = m[1] ? Math.max(0, open - 1) : open + 1;
  return open > 0;
}

marked.use({
  tokenizer: {
    list(src) {
      const read = (text) => marked.Tokenizer.prototype.list.call(this, text);
      const { lexer } = this;
      const top = lexer.state.top;
      const queued = lexer.inlineQueue.length;
      let token = read(src);
      const cut = token && top ? closerBelowList(token.raw) : -1;
      // In a quote the lexer reads the quote's own text, never the document's.
      if (cut > 0 && String(lexer.md2docDoc || '').endsWith(src)) {
        lexer.inlineQueue.length = queued;
        lexer.state.top = top;
        token = read(token.raw.slice(0, cut));
      }
      return token ? normalizeListToken(token) : token;
    },
  },
});

// Is the last of an item's own lines a closing tag on its own that nothing in the
// item opened? The page shows no trace of it (the browser drops the tag), so the
// item could only be written back without it: the block map leaves the line out.
function endsInStrayCloser(own) {
  const tag = own.length > 1 ? CLOSER.exec(own[own.length - 1].trim()) : null;
  return !!tag && !openIn(own.slice(0, -1).join('\n'), tag[1]);
}

module.exports = { normalizeListToken, closerBelowList, endsInStrayCloser };
