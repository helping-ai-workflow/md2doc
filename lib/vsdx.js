'use strict';

const zlib = require('zlib');

// Visio .vsdx (an OPC zip of XML parts): the part md2doc answers in Node.
//
// Which pages a file has, in Visio's order, is needed while the document is
// being rendered (a `#page` must be resolved, and reported when there is no
// such page), long before any browser exists. Drawing the pages is
// lib/drawio.js's job: draw.io's own importer turns the parts read here into
// an mxfile inside the bake Chromium.
//
// No zip dependency: a zip's central directory is a few fixed-size records,
// and Node has inflate. The importer's JSZip calls are answered from the
// entries read here (see importVsdx in lib/drawio.js), so nothing unzips a
// file twice and one set of limits covers both.

const MAX_ENTRIES = 20000;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;   // uncompressed, a damaged or hostile zip stops here

const OLE_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);

function readZip(buf) {
  if (buf.length >= 4 && buf.subarray(0, 4).equals(OLE_MAGIC)) {
    // Both an old binary .vsd and a password / rights protected .vsdx are OLE.
    throw new Error('it is an old .vsd or a protected file; save it in Visio as an unprotected .vsdx');
  }
  // End of central directory: 22 bytes plus a comment of up to 64 KB.
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 0xffff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('it is not a .vsdx (no zip directory)');
  const count = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new Error('its zip directory is too large');
  const entries = new Map();   // part name -> { method, start, size }
  for (let i = 0; i < count; i++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50) {
      throw new Error('its zip directory is damaged');
    }
    const method = buf.readUInt16LE(at + 10);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLen);
    at += 46 + nameLen + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
    if (name.endsWith('/')) continue;
    if (local + 30 > buf.length) throw new Error('its zip directory is damaged');
    // The local header's own name / extra lengths, which may differ.
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + size > buf.length) throw new Error('it is cut short');
    entries.set(name, { method, start, size });
  }
  let left = MAX_TOTAL_BYTES;
  return {
    names: Array.from(entries.keys()),
    read(name) {
      const e = entries.get(name);
      if (!e) return null;
      const raw = buf.subarray(e.start, e.start + e.size);
      let out;
      if (e.method === 0) out = raw;
      else if (e.method === 8) out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, left) });
      else throw new Error('it uses an unsupported zip compression');
      left -= out.length;
      if (left < 0) throw new Error('it is too large when unpacked');
      return out;
    },
  };
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXmlEntities(s) {
  return String(s).replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi, (m, hex, dec, named) => {
    if (named) return NAMED_ENTITIES[named.toLowerCase()];
    const code = hex ? parseInt(hex, 16) : Number(dec);
    try { return String.fromCodePoint(code); } catch (_) { return m; }
  });
}

function xmlText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le', 2);
  return buf.toString('utf8').replace(/^\ufeff/, '');
}

function attrOf(tag, name) {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')').exec(tag);
  return m ? decodeXmlEntities(m[1] !== undefined ? m[1] : m[2]) : '';
}

// The part of each <Page>, in the same order.
function pagePartsOf(zip) {
  const rels = zip.read('visio/pages/_rels/pages.xml.rels');
  const target = new Map();
  for (const [tag] of (rels ? xmlText(rels) : '').matchAll(/<Relationship\b[^>]*>/g)) {
    target.set(attrOf(tag, 'Id'), attrOf(tag, 'Target'));
  }
  return [...xmlText(zip.read('visio/pages/pages.xml')).matchAll(/<Rel\b[^>]*>/g)]
    .map(([tag]) => 'visio/pages/' + (target.get(attrOf(tag, 'r:id')) || ''));
}

// A page a program wrote and Visio has not saved since: Visio works out the
// values on opening, so until then a label can still be hidden and a glued
// connector still lie at 0,0. Two signs: a text field's row numbered by N (see
// fieldRowsByIndex), and a connector whose four glued ends are all 0.
function neverSavedByVisio(page) {
  if (!page) return false;
  const xml = xmlText(page);
  if (fieldRowsByIndex(xml) !== xml) return true;
  return xml.split(/<Shape\b/).slice(1).some((shape) => {
    const ends = [...shape.matchAll(/<Cell\b[^>]*\bN=["'](?:Begin|End)[XY]["'][^>]*>/g)].map((m) => m[0]);
    return ends.length === 4 && ends.every((c) => /_WALKGLUE\(/.test(c) && Number(attrOf(c, 'V')) === 0);
  });
}

// Every page in file order (Visio's tab order). `name` is the tab's text;
// `nameU` the universal name, which a localized Visio keeps apart ("頁-1" is
// "Page-1"). A background page is drawn into the pages that use it, never on
// its own, and has no number.
function pagesOf(zip) {
  const xml = zip.read('visio/pages/pages.xml');
  if (!xml || !zip.names.includes('visio/document.xml')) throw new Error('it is not a Visio drawing');
  const pages = [];
  const parts = pagePartsOf(zip);
  const re = /<Page\b((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  const text = xmlText(xml);
  let m;
  while ((m = re.exec(text)) !== null) {
    pages.push({
      name: attrOf(m[1], 'Name') || attrOf(m[1], 'NameU'),
      nameU: attrOf(m[1], 'NameU'),
      background: /^(?:1|true)$/i.test(attrOf(m[1], 'Background')),
      unsaved: neverSavedByVisio(parts[pages.length] && zip.read(parts[pages.length])),
    });
  }
  if (!pages.length) throw new Error('it has no pages');
  // Nothing but background pages: they are all there is to show.
  if (pages.every((p) => p.background)) pages.forEach((p) => { p.background = false; });
  return pages;
}

// A text field's row is numbered by IX in a file Visio saved. visiowork writes
// N="0" instead; Visio and LibreOffice take both, draw.io's importer only IX,
// and then shows the master's text (every port reads "port").
function fieldRowsByIndex(xml) {
  return xml.replace(/<Section\b[^>]*\bN=["']Field["'][^>]*>[\s\S]*?<\/Section>/g, (section) =>
    section.replace(/<Row\b(?![^>]*\sIX=)([^>]*?)\sN=(["']\d+["'])/g, '<Row$1 IX=$2'));
}

// The parts draw.io's importer reads: every XML part and the pictures.
function importerPartsOf(zip) {
  return zip.names
    .filter((n) => /\.(?:xml|rels)$/i.test(n) || /^visio\/media\//i.test(n))
    .map((n) => {
      let data = zip.read(n);
      if (/^visio\/(?:pages|masters)\/[^/]*\.xml$/i.test(n)) data = Buffer.from(fieldRowsByIndex(xmlText(data)), 'utf8');
      return { name: n, b64: data.toString('base64') };
    });
}

module.exports = { readZip, pagesOf, importerPartsOf, decodeXmlEntities };
