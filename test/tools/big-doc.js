'use strict';

// A document at the scale of the real spec that showed the open-time diagram
// stalls (650 KB of markdown, ~18k elements, 9 WaveDrom, 5 Graphviz, 1 Mermaid,
// ~2.7 MB of base64 images). Generated on the spot so no large file is
// committed. Deterministic: the same call writes the same bytes.
//
//   const { writeBigDoc } = require('./tools/big-doc');
//   const mdPath = writeBigDoc(dir);   // dir/big.md + dir/assets/*.png

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC = (() => {
  const t = [];
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  let crc = 0xffffffff;
  for (const b of body) crc = CRC[(crc ^ b) & 0xff] ^ (crc >>> 8);
  const crcBuf = Buffer.alloc(4); crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
  return Buffer.concat([len, body, crcBuf]);
}
// Pseudo-random noise compresses poorly, so the PNG keeps roughly W*H*3 bytes
// (the real document's images are screenshots and photos, not flat colour).
function noisePng(W, H, seed) {
  let s = seed >>> 0;
  const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s >>> 24; };
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    const row = y * (W * 3 + 1);
    for (let x = 0; x < W * 3; x++) raw[row + 1 + x] = rnd();
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 1 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const WAVES = [
  '{ signal: [\n  { name: "clk", wave: "p.......|..." },\n  { name: "valid", wave: "0.1..0.1|.0." },\n  { name: "data", wave: "x.345x.6|.x.", data: ["a0", "a1", "a2", "b0"] },\n  { name: "ready", wave: "1...0..1|..." }\n]}',
  '{ signal: [\n  { name: "clk_tx", wave: "P.........", period: 1 },\n  ["tx",\n    { name: "tvalid", wave: "01.....0..", node: ".a.....b.." },\n    { name: "tdata", wave: "x=======x.", data: ["H0", "H1", "P0", "P1", "P2", "P3", "FCS"] },\n    { name: "tlast", wave: "0......10." }\n  ],\n  {},\n  { name: "pause", wave: "0..1.0...." }\n], edge: ["a~>b frame"], head: { text: "TX frame", tick: 0 } }',
  '{ signal: [\n  { name: "req", wave: "01..0...1..0" },\n  { name: "gnt", wave: "0.1..0...1.0" },\n  { name: "bus", wave: "z.=..z...=.z", data: ["m0", "m1"] }\n], config: { hscale: 2 } }',
];
const DOTS = [
  'digraph tx { rankdir=LR; node [shape=box]; mac -> pcs -> pma -> serdes; mac -> stats; pcs -> fec -> pma; }',
  'digraph fsm { idle -> wait [label="start"]; wait -> run [label="ack"]; run -> idle [label="done"]; run -> err [label="crc"]; err -> idle; }',
];
const MERMAID = [
  'flowchart LR',
  '  A[Host] -->|cfg| B(MAC merge)',
  '  B --> C{Preempt?}',
  '  C -->|yes| D[Express queue]',
  '  C -->|no| E[Preemptable queue]',
  '  D --> F[PCS]',
  '  E --> G[Fragmenter] --> F',
  '  F --> H[PMA] --> I[(Link)]',
  '  I --> J[Peer verify]',
  '  J -->|respond| B',
].join('\n');

function para(s, i) {
  return ('Paragraph ' + i + ' of section ' + s + ' describes how the transmit path forwards each beat, keeps `sideband_' + i +
    '` aligned with **data**, and reports *errors* to the host. ').repeat(2);
}

// Returns the markdown path. `opts.sections` scales the document (defaults to
// the real document's size).
function writeBigDoc(dir, opts) {
  const o = Object.assign({ sections: 110, waves: 9, dots: 5, mermaids: 1, images: 6, imageSide: 340 }, opts || {});
  const assets = path.join(dir, 'assets');
  fs.mkdirSync(assets, { recursive: true });
  for (let k = 0; k < o.images; k++) fs.writeFileSync(path.join(assets, 'img' + k + '.png'), noisePng(o.imageSide, o.imageSide, 7 + k));
  const md = ['# Big Spec', '', '**Document Type:** Module spec', ''];
  // Spread the diagrams over the whole document, the first one well below
  // the first screen (as in the real spec, where the overview is text).
  const total = o.waves + o.dots + o.mermaids + o.images;
  const slots = [];
  for (let k = 0; k < o.waves; k++) slots.push({ kind: 'wave', k });
  for (let k = 0; k < o.dots; k++) slots.push({ kind: 'dot', k });
  for (let k = 0; k < o.mermaids; k++) slots.push({ kind: 'mermaid', k });
  for (let k = 0; k < o.images; k++) slots.push({ kind: 'img', k });
  // interleave deterministically
  slots.sort((a, b) => ((a.k * 7 + a.kind.length * 3) % total) - ((b.k * 7 + b.kind.length * 3) % total));
  const at = new Map();
  slots.forEach((slot, n) => at.set(2 + Math.floor(n * (o.sections - 3) / slots.length), (at.get(2 + Math.floor(n * (o.sections - 3) / slots.length)) || []).concat([slot])));
  for (let s = 1; s <= o.sections; s++) {
    md.push('## ' + s + '. Section ' + s, '');
    for (let i = 0; i < 6; i++) md.push(para(s, i), '');
    md.push('### ' + s + '.1 Registers', '');
    md.push('| Field | Bits | Access | Reset | Description |', '|---|---|---|---|---|');
    for (let r = 0; r < 14; r++) md.push('| `reg_' + s + '_' + r + '` | [' + (r + 7) + ':' + r + '] | RW | 0x0 | Controls lane ' + r + ' of block ' + s + '; written by firmware during bring-up |');
    md.push('');
    md.push('### ' + s + '.2 Notes', '');
    for (let i = 0; i < 6; i++) md.push('- Item ' + i + ' of ' + s + ': the `cfg_' + i + '` bit gates **stage ' + i + '** of the pipeline', '');
    md.push('```c', 'uint32_t read_' + s + '(void) { return *(volatile uint32_t *)0x' + (0x4000 + s).toString(16) + '; }', '```', '');
    for (let i = 6; i < 12; i++) md.push(para(s, i), '');
    for (const slot of at.get(s) || []) {
      if (slot.kind === 'wave') md.push('```wavedrom', WAVES[slot.k % WAVES.length], '```', '');
      if (slot.kind === 'dot') md.push('```dot', DOTS[slot.k % DOTS.length], '```', '');
      if (slot.kind === 'mermaid') md.push('```mermaid', MERMAID, '```', '');
      if (slot.kind === 'img') md.push('![figure ' + slot.k + '](assets/img' + slot.k + '.png)', '');
    }
  }
  const mdPath = path.join(dir, 'big.md');
  fs.writeFileSync(mdPath, md.join('\n'), 'utf8');
  return mdPath;
}

module.exports = { writeBigDoc };
