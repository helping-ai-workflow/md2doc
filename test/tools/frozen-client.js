'use strict';
// lib/editor/client.js for a test that drives the edit page, with the arrays its
// state modules hand out frozen: the document's `lines`, `blocks` and every
// block record (docState, lib/editor/doc-state.js), and what the last render drew
// (renderState, lib/editor/render-state.js), and the list of keys held during a write
// (flightState, lib/editor/flight-state.js). Those are the modules' own arrays, so
// code outside could still write in one, by any spelling; under a test that write
// throws where it is made. The shipped page freezes nothing. The timing suites
// serve the plain file, so they measure what ships (test/editor-modules.test.js
// has the list).
const { CLIENT_ONLY } = require('./client-source.js');

// Runs in the page, after the modules and before client.js (and in node, in
// their tests), so it uses nothing from this file.
function freezeState(root) {
  // What each module hands out that holds data. Not the rest of renderState: a
  // carry or a capture holds nodes of the page.
  const HELD = { md2docDocState: ['lines', 'blocks'], md2docRenderState: ['drawnParts', 'drawnLines', 'base'], md2docFlightState: ['held'] };
  const LIST_ONLY = 'held'; // its entries hold nodes of the page, and get their place later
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
    const create = (opened, ...rest) => {
      const state = made(opened, ...rest);
      const read = (key) => (key === LIST_ONLY ? Object.freeze(state[key]) : deep(state[key]));
      const held = () => arrays.forEach(read);
      // A commit function is handed the same arrays, and commitBoth()'s second one
      // the arrays its first answered with.
      const over = (plan) => plan && ((st, typed) => { deep(st.lines); deep(st.blocks); return plan(st, typed); });
      const seen = {};
      for (const [key, d] of Object.entries(Object.getOwnPropertyDescriptors(state))) {
        if (d.get) seen[key] = { enumerable: true, get: () => (arrays.includes(key) ? read(key) : state[key]) };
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
