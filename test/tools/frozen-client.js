'use strict';
// lib/editor/client.js for a test that drives the edit page, with the arrays its
// two state modules hand out frozen: the document's `lines`, `blocks` and every
// block record (docState, lib/editor/doc-state.js), and what the last render drew
// (renderState, lib/editor/render-state.js). Those are the modules' own arrays, so
// code outside could still write in one, by any spelling; under a test that write
// throws where it is made. The shipped page freezes nothing. The timing suites
// serve the plain file, so they measure what ships (test/editor-modules.test.js
// has the list).
const { CLIENT_ONLY } = require('./client-source.js');

// Runs in the page, after both modules and before client.js (and in node, in
// their tests), so it uses nothing from this file.
function freezeState(root) {
  // What each module hands out that holds data. Not the rest of renderState: a
  // carry or a capture holds nodes of the page.
  const HELD = { md2docDocState: ['lines', 'blocks'], md2docRenderState: ['drawnParts', 'drawnLines', 'base'] };
  const done = new WeakSet();
  function deep(value) {
    if (value === null || typeof value !== 'object' || done.has(value)) return value;
    done.add(value);
    Object.values(value).forEach(deep);
    return Object.freeze(value);
  }
  for (const [name, arrays] of Object.entries(HELD)) {
    if (!root[name]) continue;
    const made = root[name].create;
    const create = (opened) => {
      const state = made(opened);
      const held = () => arrays.forEach((key) => deep(state[key]));
      // A commit function is handed the same arrays, and commitBoth()'s second one
      // the arrays its first answered with.
      const over = (plan) => plan && ((st, typed) => { deep(st.lines); deep(st.blocks); return plan(st, typed); });
      const seen = {};
      for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(state))) {
        if (d.get) seen[key] = { enumerable: true, get: () => (arrays.includes(key) ? deep(state[key]) : state[key]) };
        else if (typeof d.value !== 'function') seen[key] = { enumerable: true, value: d.value };
        else {
          seen[key] = { enumerable: true, value: (...args) => {
            held();
            const answer = d.value(...(key === 'commit' || key === 'commitBoth' ? args.map(over) : args));
            held();
            return answer;
          } };
        }
      }
      return Object.freeze(Object.defineProperties({}, seen));
    };
    root[name] = Object.assign({}, root[name], { create });
  }
}

// The directive comes first again: without it client.js would run sloppy, where
// a write to a frozen object is dropped in silence.
const CLIENT_SRC = "'use strict';\n(" + freezeState + ')(window);\n' + CLIENT_ONLY;

module.exports = { CLIENT_SRC, freezeState };
