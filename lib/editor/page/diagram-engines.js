'use strict';
/* One feature of the edit page, injected into it ahead of client.js as
   `window.md2docPageDiagramEngines` (lib/editor/page/index.js). The contract is in
   docs/claude/editor-modules.md. Interpolated raw into a <script> tag, so it
   must never contain a closing script tag. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.md2docPageDiagramEngines = factory();
})(typeof self !== 'undefined' ? self : this, function () {

// The scripts and the stylesheet a diagram needs, loaded when the first one appears on a page that opened without:
// Mermaid, WaveDrom, the KaTeX stylesheet.
//
// State read: nothing.
// State written: nothing.
// Gives: loadDiagramEngine, ensureDiagramEngines, diagramEngineGaveUp.
function create(page) {
  const {} = page;

  // ── v3.15.0 T4 (D12, R9): diagram engines on demand ────────────────────
  //
  // The edit page inlines Mermaid / WaveDrom / the KaTeX stylesheet only when
  // the document used them at load (lib/md2doc.js; mermaid alone is 3.3 MB).
  // After a render, a `.mermaid` host, a WaveDrom source or a `.katex` node
  // whose engine is missing loads it from GET /api/lib/<name>
  // (lib/editor/server.js) — each engine once, the promise memoised; an
  // engine whose load failed is not asked for again on this page — and then
  // window.__md2docInitDiagrams(root) runs again to draw what was waiting.
  const diagramEngineLoads = {};
  // R61: an engine whose load failed is not asked for again on this page —
  // without it, a missing package meant one failed request per render.
  const diagramEngineGaveUp = {};
  function loadDiagramEngine(name) {
    if (diagramEngineLoads[name]) return diagramEngineLoads[name];
    let p;
    if (name === 'katex.css') {
      p = fetch('/api/lib/katex.css').then((r) => {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      }).then((css) => {
        const st = document.createElement('style');
        st.setAttribute('data-md2doc-math', '');
        st.textContent = css;
        document.head.appendChild(st);
      });
    } else {
      p = new Promise((resolve, reject) => {
        const sc = document.createElement('script');
        sc.src = '/api/lib/' + name;
        sc.onload = () => resolve();
        sc.onerror = () => reject(new Error('could not load ' + name));
        document.head.appendChild(sc);
      });
    }
    diagramEngineLoads[name] = p.catch((e) => {
      delete diagramEngineLoads[name];
      diagramEngineGaveUp[name] = true;
      throw e;
    });
    return diagramEngineLoads[name];
  }
  function ensureDiagramEngines(root) {
    if (!root || !root.querySelector) return Promise.resolve();
    const need = [];
    // v3.30.0: a host the server drew (data-md2doc-baked) needs no engine.
    if (typeof window.mermaid === 'undefined' && root.querySelector('.mermaid:not([data-md2doc-baked])')) need.push('mermaid.js');
    if (typeof window.WaveDrom === 'undefined' && root.querySelector('script[type="WaveDrom"]')) need.push('wavedrom.js');
    if (!document.querySelector('style[data-md2doc-math]') && root.querySelector('.katex')) need.push('katex.css');
    const want = need.filter((name) => !diagramEngineGaveUp[name]);
    if (!want.length) return Promise.resolve();
    return Promise.all(want.map(loadDiagramEngine)).then(() => {
      if (!window.__md2docInitDiagrams) return;
      try {
        window.__md2docInitDiagrams(root);
      } catch (e) {
        // Same contract as the render's own call: never break the editor.
      }
    }, () => {
      // A load that failed leaves the block as its source shows it.
    });
  }

  return {
    loadDiagramEngine, ensureDiagramEngines, diagramEngineGaveUp,
  };
}

return { create };

});
