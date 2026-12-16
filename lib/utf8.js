'use strict';
// v3.22.1 (batch 1): is this file UTF-8 text? md2doc reads every document as
// UTF-8, so a Big5 / Shift-JIS / other legacy file decodes with U+FFFD in
// place of every character it cannot read. The editor refuses to open or save
// such a file (lib/editor/server.js); the CLI render warns (lib/md2doc.js).
// buffer.isUtf8 is Node >= 18.14; the round trip is the same test for older 18s.
const bufferIsUtf8 = require('buffer').isUtf8;
function isUtf8Bytes(bytes) {
  if (typeof bufferIsUtf8 === 'function') return bufferIsUtf8(bytes);
  return Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes);
}
module.exports = { isUtf8Bytes };
