/* v3.28.0 (16): 「重新編號標題」, the pure part. Given the document's headings
   in order ({ depth, text }), it says which ones get a new section number.
   Rules (owner-approved, docs/README): only a heading whose text starts with
   a number (1. / 1.2 / 1.2.3 followed by a space) is numbered; unnumbered
   headings are left alone and do not count; H1 is never touched; an H2 is n,
   an H3 n.m, an H4 n.m.k (and so on), counted in document order. A number's
   own form is kept: a trailing dot stays a trailing dot. The counting is
   lib/numbering.js's.
   UMD: window.md2docRenumber on the edit page (lib/editor/server.js), and
   require()-able for test/renumber.test.js. No DOM, no editor state. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('../numbering.js'));
  else root.md2docRenumber = factory(root.md2docNumbering);
})(typeof self !== 'undefined' ? self : this, function (numbering) {
  'use strict';
  var NUMBER = /^(\d+(?:\.\d+)*)(\.?)([ \t]+)/;

  // -> [{ index, from, to, text }] for every heading whose number changes:
  // `from` / `to` the numbers as shown (no trailing dot), `text` the
  // heading's new text.
  function planRenumber(headings) {
    var changes = [];
    var found = (headings || []).map(function (h) {
      var depth = Number(h.depth);
      return { depth: depth, text: String(h.text == null ? '' : h.text), m: depth >= 2 ? NUMBER.exec(String(h.text == null ? '' : h.text)) : null };
    });
    numbering.countHeadings(found.map(function (h) { return { depth: h.depth, nums: h.m && [] }; }), { base: 2 }).forEach(function (n, index) {
      var h = found[index];
      var to = n && n.join('.');
      if (!n || to === h.m[1]) return;
      changes.push({ index: index, from: h.m[1], to: to, text: to + h.m[2] + h.m[3] + h.text.slice(h.m[0].length) });
    });
    return changes;
  }

  // 「將更新 27 個標題的編號（1 → 2、3.2 → 3.3 …）。」: the count, the first
  // two pairs, and an ellipsis when there are more.
  function confirmMessage(changes) {
    var pairs = changes.slice(0, 2).map(function (c) { return c.from + ' → ' + c.to; }).join('、');
    return '將更新 ' + changes.length + ' 個標題的編號（' + pairs + (changes.length > 2 ? ' …' : '') + '）。';
  }
  function doneMessage(n) { return '已更新 ' + n + ' 個標題，Ctrl+Z 可復原'; }
  var NOTHING_MESSAGE = '標題編號都已正確，不需要更新';

  return { planRenumber: planRenumber, confirmMessage: confirmMessage, doneMessage: doneMessage,
    NOTHING_MESSAGE: NOTHING_MESSAGE };
});
