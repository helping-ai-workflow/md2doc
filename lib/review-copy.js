'use strict';
// 匯出審閱版: the HTML a colleague comments in. The ordinary reader page, made the
// ordinary way, with three things put into it: the look of comments, a copy of the
// page taken before its scripts run (so 儲存意見 can write the file again), and the
// tools with their data block. Nothing of the reader page itself is changed.
// Notes: docs/claude/review.md.
const fs = require('fs');
const path = require('path');
const { DATA_ID, scriptJson } = require('./review.js');
const { copyCss } = require('./review-css.js');

const source = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/<\/script/gi, '<\\/script');
// The end of the document's own HTML in lib/md2doc.js's template.
const CONTENT_END = '</main>\n</div>\n\n';

// Runs right after the document was parsed, before anything of the page does. Kept
// as text: a copy in the page would fetch and count twice.
function takeCopy() {
  const html = (el) => {
    const t = document.implementation.createHTMLDocument('').importNode(el, true);
    t.querySelectorAll('pre, textarea, listing').forEach((p) => { const n = p.firstChild; if (n && n.nodeType === 3 && n.nodeValue[0] === '\n') n.nodeValue = '\n' + n.nodeValue; });
    return t;
  };
  const head = html(document.head);
  [...head.children].forEach((e) => { if (!e.hasAttribute('data-rv')) e.remove(); });
  const body = html(document.body);
  body.querySelector(':scope > script[data-rv-copy]').remove();
  window.md2docReviewPage = { head: head.outerHTML, body: body.innerHTML };
}

// The pieces of a stretch of the template: each script, and the text between.
function pieces(html) {
  const out = [];
  let from = 0;
  for (;;) {
    const at = html.indexOf('<script', from);
    if (at < 0) { out.push(html.slice(from)); return out; }
    if (at > from) out.push(html.slice(from, at));
    from = html.indexOf('</script>', at) + '</script>'.length;
    out.push({ script: html.slice(at, from) });
  }
}

// reviewCopy(html, data) -> html. `data`: newReview()'s (lib/review.js).
function reviewCopy(html, data) {
  const headAt = html.indexOf('<head>');
  const headEnd = html.indexOf('</head>');
  const bodyAt = html.indexOf('<body', headEnd);
  const bodyOpen = html.slice(bodyAt, html.indexOf('>', bodyAt) + 1);
  const end = html.lastIndexOf(CONTENT_END);
  if (headAt < 0 || headEnd < 0 || bodyAt < 0 || end < 0) throw new Error('not a reader page');
  const contentEnd = end + CONTENT_END.length;

  // the head's own elements, marked: what a browser extension adds is not saved
  const head = html.slice(headAt + '<head>'.length, headEnd)
    .replace(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>|<(meta|link|title)\b/g, (m, tag, attrs, inner, other) => (tag ? '<' + tag + ' data-rv=""' + attrs + '>' + inner + '</' + tag + '>' : '<' + other + ' data-rv=""'));

  const copyScript = '<script data-rv-copy="">(' + takeCopy.toString() + ')();</script>';
  const parts = pieces(copyScript + html.slice(contentEnd, html.lastIndexOf('</body>')));
  parts.push({ script: '<script type="application/json" id="' + DATA_ID + '">' + scriptJson(data) + '</script>' }, '\n');
  const listAt = parts.length;
  parts.push({ script: '' }, '\n');
  for (const name of ['review-place.js', 'review-ui.js', 'review-tool.js']) parts.push({ script: '<script>' + source(name) + '</script>' }, '\n');
  parts.push(html.slice(html.lastIndexOf('</body>')));

  const open = '<!DOCTYPE html>\n' + html.slice(html.indexOf('<html'), html.indexOf('>', html.indexOf('<html')) + 1) + '\n';
  let n = 0;
  const tail = parts.map((p) => (typeof p === 'string' ? p : n++));
  parts[listAt].script = '<script type="application/json" id="md2doc-review-parts">' + scriptJson({ open, body: '\n' + bodyOpen, tail }) + '</script>';
  return open + '<head>' + head + '<style data-rv="">\n' + copyCss() + '</style>\n</head>\n' + bodyOpen + html.slice(bodyAt + bodyOpen.length, contentEnd) +
    parts.map((p) => (typeof p === 'string' ? p : p.script.replace(/^<script/, '<script data-rv=""'))).join('');
}

module.exports = { reviewCopy };
