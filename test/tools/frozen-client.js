'use strict';
// lib/editor/client.js for a test that drives the edit page, with the arrays of
// the document frozen: `lines`, `blocks` and every block record. docState
// (lib/editor/doc-state.js) hands out its own arrays, so code outside it could
// still write in one, by any spelling; under a test that write throws where it
// is made. The shipped page freezes nothing. The timing suites serve the plain
// file, so they measure what ships (test/editor-modules.test.js has the list).
const { CLIENT_ONLY } = require('./client-source.js');

// Runs in the page, after doc-state.js and before client.js (and in node, in
// test/doc-state.test.js), so it uses nothing from this file.
function freezeDocument(root) {
  const made = root.md2docDocState.create;
  const done = new WeakSet();
  function deep(value) {
    if (value === null || typeof value !== 'object' || done.has(value)) return value;
    done.add(value);
    Object.values(value).forEach(deep);
    return Object.freeze(value);
  }
  function create(opened) {
    const doc = made(opened);
    const held = () => { deep(doc.lines); deep(doc.blocks); };
    // A commit function is handed the same arrays, and commitBoth()'s second one
    // the arrays its first answered with.
    const over = (plan) => plan && ((st, typed) => { deep(st.lines); deep(st.blocks); return plan(st, typed); });
    const seen = {};
    for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(doc))) {
      if (d.get) seen[name] = { enumerable: true, get: () => deep(doc[name]) };
      else if (typeof d.value !== 'function') seen[name] = { enumerable: true, value: d.value };
      else {
        seen[name] = { enumerable: true, value: (...args) => {
          held();
          const answer = d.value(...(name === 'commit' || name === 'commitBoth' ? args.map(over) : args));
          held();
          return answer;
        } };
      }
    }
    return Object.freeze(Object.defineProperties({}, seen));
  }
  root.md2docDocState = Object.assign({}, root.md2docDocState, { create });
}

// The directive comes first again: without it client.js would run sloppy, where
// a write to a frozen object is dropped in silence.
const CLIENT_SRC = "'use strict';\n(" + freezeDocument + ')(window);\n' + CLIENT_ONLY;

module.exports = { CLIENT_SRC, freezeDocument };
