'use strict';

// Cuts vsdx-import.min.js out of draw.io's extensions.min.js (3.9 MB: Mermaid,
// ELK, GraphML, Lucid, JSZip and more, none of it needed here):
//   node vendor/drawio/extract-vsdx-import.js path/to/extensions.min.js
// Two verbatim runs, joined: the Closure helpers at the head of the file, and
// the compiled bmpDecoder.js + importer.js + emf-svg.js, which upstream's
// build.xml lists next to each other. No byte is changed.

const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(process.argv[2], 'utf8');
const at = (mark) => {
  const i = src.indexOf(mark);
  if (i < 0 || src.indexOf(mark, i + 1) >= 0) throw new Error('expected exactly once: ' + mark);
  return i;
};
if (!src.startsWith('var $jscomp=')) throw new Error('the Closure helpers are not where they were');
const out = src.slice(0, src.indexOf('LucidImporter={};')) + '\n' +
  src.slice(at('function BmpDecoder('), at('function mxGraphMlCodec('));
fs.writeFileSync(path.join(__dirname, 'vsdx-import.min.js'), out);
console.log(out.length + ' characters');
