'use strict';
// 匯出審閱版: the HTML a colleague comments in. The ordinary reader page, made the
// ordinary way, with three things put into it: the look of comments, a copy of the
// page taken before its scripts run (so 儲存意見 can write the file again), and the
// tools with their data block. Nothing of the reader page itself is changed, but for
// one thing: this file goes from hand to hand, so no script of the document runs in it
// (the ordinary page runs them). The policy lets only md2doc's own through, by nonce.
// Notes: docs/claude/review.md.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nonceScriptTags } = require('./page-nonce.js');
const { DATA_ID, scriptJson } = require('./review.js');
const { closersFor } = require('./review-balance.js');
const { copyCss } = require('./review-css.js');

const source = (name) => fs.readFileSync(path.join(__dirname, name), 'utf8').replace(/<\/script/gi, '<\\/script');
// Where the document's own HTML begins and ends in lib/md2doc.js's template. The first
// of one and the last of the other: the document can hold the same words in between.
const CONTENT_OPEN = '\n<main class="content" id="md2doc-content">\n';
const CONTENT_END = '</main>\n</div>\n\n';

// Runs right after the document was parsed, before anything of the page does. Kept
// as text: a copy in the page would fetch and count twice.
function takeCopy() {
  // the copy's document runs no scripts, so it would take a <noscript>'s source for words
  const raw = [];
  const back = (s) => s.replace(/\uE000(\d+)\uE001/g, (m, n) => (raw[n] === undefined ? m : raw[n]));
  const html = (el) => {
    const t = document.implementation.createHTMLDocument('').importNode(el, true);
    t.querySelectorAll('pre, textarea, listing').forEach((p) => { const n = p.firstChild; if (n && n.nodeType === 3 && n.nodeValue[0] === '\n') n.nodeValue = '\n' + n.nodeValue; });
    t.querySelectorAll('noscript').forEach((p) => { raw.push(p.textContent); p.textContent = '\uE000' + (raw.length - 1) + '\uE001'; });
    return t;
  };
  const head = html(document.head);
  [...head.children].forEach((e) => { if (!e.hasAttribute('data-rv')) e.remove(); });
  const body = html(document.body);
  const mine = body.querySelectorAll('script[data-rv-copy]');
  mine[mine.length - 1].remove(); // the document may hold one that looks the same, before it
  window.md2docReviewPage = { head: back(head.outerHTML), body: back(body.innerHTML) };
}

// After the tools: a page without them must not pass for an ordinary one.
function toldOfFailure() {
  if (window.md2docReview) return;
  const p = document.createElement('p');
  p.className = 'rv-note rv-failed';
  p.setAttribute('role', 'alert');
  p.textContent = '無法顯示意見工具，這個檔案不能留意見。請告訴傳給您的人。';
  document.body.prepend(p);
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
  const contentAt = html.indexOf(CONTENT_OPEN, bodyAt);
  if (headAt < 0 || headEnd < 0 || bodyAt < 0 || contentAt < 0 || end < contentAt) throw new Error('not a reader page');
  const contentEnd = end + CONTENT_END.length;
  const content = html.slice(contentAt, end).replace(/<plaintext\b/gi, '<pre'); // has no end at all
  const nonce = crypto.randomBytes(18).toString('base64');
  const policy = '\n<meta http-equiv="Content-Security-Policy" content="script-src \'nonce-' + nonce + '\' \'strict-dynamic\'; object-src \'none\'; base-uri \'none\'">';
  const mine = (tag) => '<' + tag + ' data-rv=""' + (tag === 'script' ? ' nonce="' + nonce + '"' : '');

  // the head's own elements, marked: what a browser extension adds is not saved
  const head = (policy + html.slice(headAt + '<head>'.length, headEnd))
    .replace(/<(script|style)\b([^>]*)>([\s\S]*?)<\/\1>|<(meta|link|title)\b/g, (m, tag, attrs, inner, other) => (tag ? mine(tag) + attrs + '>' + inner + '</' + tag + '>' : '<' + other + ' data-rv=""'));

  const copyScript = '<script data-rv-copy="">(' + takeCopy.toString() + ')();</script>';
  const parts = pieces(copyScript + html.slice(contentEnd, html.lastIndexOf('</body>')));
  parts.push({ script: '<script type="application/json" id="' + DATA_ID + '">' + scriptJson(data) + '</script>' }, '\n');
  const listAt = parts.length;
  parts.push({ script: '' }, '\n');
  for (const name of ['review-place.js', 'review-ui.js', 'review-tool.js']) parts.push({ script: '<script>' + source(name) + '</script>' }, '\n');
  parts.push({ script: '<script>(' + toldOfFailure.toString() + ')();</script>' }, '\n', html.slice(html.lastIndexOf('</body>')));

  const open = '<!DOCTYPE html>\n' + html.slice(html.indexOf('<html'), html.indexOf('>', html.indexOf('<html')) + 1) + '\n';
  let n = 0;
  const tail = parts.map((p) => (typeof p === 'string' ? p : n++));
  parts[listAt].script = '<script type="application/json" id="md2doc-review-parts">' + scriptJson({ open, body: '\n' + bodyOpen, tail }) + '</script>';
  return open + '<head>' + head + '<style data-rv="">\n' + copyCss() + '</style>\n</head>\n' + bodyOpen +
    nonceScriptTags(html.slice(bodyAt + bodyOpen.length, contentAt), nonce) + content + closersFor(content) + html.slice(end, contentEnd) +
    parts.map((p) => (typeof p === 'string' ? p : p.script.replace(/^<script/, () => mine('script')))).join('');
}

module.exports = { reviewCopy };
