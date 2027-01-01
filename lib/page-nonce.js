'use strict';
// A nonce on md2doc's own scripts and on none of the document's: the edit page
// and the 比較版本 view (lib/editor/server.js), and the comparison written to a
// file (lib/compare-page.js). The page's policy runs only what carries it.

// Which <script> tags of a rendered page are md2doc's own: every one before
// the content column and every one after it. The document's own HTML is only
// ever inside `<main class="content">` … `</main>` (the TOC is built in the
// browser from the escaped section JSON, the title is escaped). Both anchors
// are the template's exact text around `${bodyHtml}` in lib/md2doc.js: the
// opening one with its newlines because the same words sit in a CSS comment
// earlier in the page, the closing one with the WaveDrom comment after it
// (LAST occurrence) so a `</main>` written in the document cannot end the
// region early. Without both anchors nothing is nonced: the page fails closed
// (no script runs) rather than open.
// The reader's page names its column, the edit page does not. Whoever asks says
// which page it is: the words of the other one can only be the document's. And
// the FIRST such place is the template's, a document can only write a later one.
const CONTENT_OPEN = { edit: '\n<main class="content">\n', reader: '\n<main class="content" id="md2doc-content">\n' };
const CONTENT_CLOSE = '</main>\n</div>\n\n<!-- WaveDrom -->';
// Adds the nonce to each <script> start tag of a chunk of markup, the way the
// browser's tokenizer finds them: a script's body ends at its first
// `</script`, and a <style> body or an HTML comment holds no tags. Script
// bodies are copied untouched (an inlined engine holds the text '<script' in
// its own string literals).
function nonceScriptTags(chunk, nonce) {
  const lower = chunk.replace(/[A-Z]/g, (c) => c.toLowerCase()); // toLowerCase() makes two characters of an İ
  let out = '';
  let i = 0;
  for (;;) {
    const lt = lower.indexOf('<', i);
    if (lt === -1) break;
    if (lower.startsWith('<!--', lt)) {
      const end = lower.indexOf('-->', lt + 4);
      const stop = end === -1 ? chunk.length : end + 3;
      out += chunk.slice(i, stop); i = stop; continue;
    }
    const isScript = /^<script[\s>]/.test(lower.slice(lt, lt + 8));
    const isStyle = /^<style[\s>]/.test(lower.slice(lt, lt + 7));
    if (!isScript && !isStyle) { out += chunk.slice(i, lt + 1); i = lt + 1; continue; }
    const name = isScript ? 'script' : 'style';
    const gt = lower.indexOf('>', lt);
    if (gt === -1) break;
    const close = lower.indexOf('</' + name, gt);
    const stop = close === -1 ? chunk.length : close;
    out += chunk.slice(i, lt) + (isScript ? '<script nonce="' + nonce + '"' + chunk.slice(lt + 7, stop) : chunk.slice(lt, stop));
    i = stop;
  }
  return out + chunk.slice(i);
}
function nonceOwnScripts(html, nonce, kind) {
  const a = html.indexOf(CONTENT_OPEN[kind]);
  const b = html.lastIndexOf(CONTENT_CLOSE);
  if (a === -1 || b === -1 || b < a) return html;
  return nonceScriptTags(html.slice(0, a), nonce) + html.slice(a, b) + nonceScriptTags(html.slice(b), nonce);
}

module.exports = { nonceScriptTags, nonceOwnScripts, CONTENT_OPEN };
