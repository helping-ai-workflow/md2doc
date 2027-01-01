'use strict';
/* What the review copy (lib/review-copy.js) and the edit page's 處理意見 panel
   (lib/editor/page/review-panel.js) have in common: the text of a page with the
   node of every character, the marks, and a card. Inlined in both as
   window.md2docReviewUi, so it must never contain a closing script tag.
   Everything a comment holds is written with textContent, never as markup.
   Notes: docs/claude/review.md. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./review-place.js'));
  else root.md2docReviewUi = factory(root.md2docReviewPlace);
})(typeof self !== 'undefined' ? self : this, function (places) {

  const OBJ = places.OBJ;
  const SPACE = /[\s\u200B\u200C\u200D\u2060\uFEFF\u00AD]/;
  // A picture, a diagram or a formula: one character of the text.
  const DRAWING = '.mermaid, .graphviz, .drawio, [id^="WaveDrom_Display_"], .wavedrom-diagram, .katex-display, .katex, .katex-error, .inline-svg, svg, img';
  // Not the document's words: the page's own controls, a callout's label, a
  // footnote's number. lib/review-text.js leaves the same out.
  const CHROME = 'button, input, textarea, select, script, style, template, .heading-anchor, .callout > .t, sup.fn, .fn-back, .fn-def-n, ' +
    '.footnotes > b, .ptoc, .drawio-sheetbar, [data-ed-transient], [class^="ed-"]:not(.ed-block):not(.ed-wys-armed):not(.ed-math):not(.ed-quote-body):not(.ed-qcode):not(.ed-li-text):not(.ed-wys-cell):not(.ed-front-matter)';

  // { text, nodes }: nodes[i] is { node, offset } for a letter, { el } for a drawing.
  function readPage(root) {
    let text = '';
    const nodes = [];
    (function walk(el) {
      for (let n = el.firstChild; n; n = n.nextSibling) {
        if (n.nodeType === 3) {
          const s = n.nodeValue;
          for (let i = 0; i < s.length; i++) if (!SPACE.test(s[i])) { text += s[i]; nodes.push({ node: n, offset: i }); }
        } else if (n.nodeType === 1) {
          if (n.matches(CHROME)) continue;
          if (n.matches(DRAWING)) { text += OBJ; nodes.push({ el: n }); } else walk(n);
        }
      }
    })(root);
    return { text, nodes };
  }

  return { readPage, DRAWING, CHROME };
});
