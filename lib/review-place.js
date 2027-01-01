'use strict';
/* A place in a document's text, written down and found again. Loads in node
   (lib/review.js) and is inlined in the review copy and the edit page as
   window.md2docReviewPlace, so it must never contain a closing script tag.
   The text is the one without white space of lib/review-text.js. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docReviewPlace = factory();
})(typeof self !== 'undefined' ? self : this, function () {

  const OBJ = '\uFFFC';          // a picture, a diagram, a formula
  const AROUND = 40;             // characters kept on each side of a quote
  const KEY_MAX = 5000;          // a longer selection is marked by its beginning

  // Where `key` occurs in `text`, overlapping ones included.
  function occurrences(text, key) {
    const out = [];
    if (key) for (let i = text.indexOf(key); i >= 0; i = text.indexOf(key, i + 1)) out.push(i);
    return out;
  }
  function sameEnd(a, b) { let n = 0; while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++; return n; }
  function sameStart(a, b) { let n = 0; while (n < a.length && n < b.length && a[n] === b[n]) n++; return n; }

  // The place of text[i .. i + length).
  //   key     those characters; before, after: what stands beside them
  //   nth, of which one it is among all that read the same
  function placeAt(text, i, length) {
    const key = text.substr(i, Math.min(length, KEY_MAX));
    const all = occurrences(text, key);
    return { key, before: text.slice(Math.max(0, i - AROUND), i), after: text.substr(i + key.length, AROUND), nth: all.indexOf(i), of: all.length };
  }

  // How well the text beside text[i] fits: [before, after], in characters.
  function around(text, i, place) {
    return [sameEnd(text.slice(Math.max(0, i - AROUND), i), place.before), sameStart(text.substr(i + place.key.length, AROUND), place.after)];
  }

  // The place in a text that says the same, but for what two ways of drawing it
  // make different (the reader's page, the edit page, the source). -1 when two
  // places fit equally well.
  function find(text, place) {
    const all = occurrences(text, place.key);
    if (all.length < 2) return all.length ? all[0] : -1;
    const fit = all.map((i) => { const a = around(text, i, place); return a[0] + a[1]; });
    const best = Math.max.apply(null, fit);
    if (all.length === place.of && fit[place.nth] === best) return all[place.nth];
    return fit.filter((f) => f === best).length === 1 ? all[fit.indexOf(best)] : -1;
  }

  // The same as [index, length] in the source of a document, where the page shows
  // one thing less: a block of `**Key:** value` lines under the title has no colons.
  function inSource(text, place) {
    const i = find(text, place);
    if (i >= 0 || occurrences(text, place.key).length) return [i, place.key.length];
    const at = [];
    let bare = '';
    for (let k = 0; k < text.length; k++) if (text[k] !== ':' && text[k] !== '：') { bare += text[k]; at.push(k); }
    const less = (s) => s.replace(/[:：]/g, '');
    const key = less(place.key);
    const j = find(bare, { key, before: less(place.before), after: less(place.after), nth: place.nth, of: place.of });
    return j < 0 ? [-1, 0] : [at[j], at[j + key.length - 1] + 1 - at[j]];
  }

  return { inSource, OBJ, AROUND, KEY_MAX, occurrences, placeAt, around, find };
});
