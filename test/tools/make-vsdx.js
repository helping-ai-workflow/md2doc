'use strict';

// A small Visio .vsdx built from text, so no binary fixture is committed.
//   makeVsdx([{ name, nameU, text, background, backPage, id, media }]) -> Buffer
// Each page holds one 2 x 1 inch box with `text`. `backPage` is the id of the
// background page drawn under it. `deflate: false` stores the parts.
// `field: 'N' | 'IX'` holds the text in a field numbered by that attribute (Visio
// saves IX, visiowork writes N); `loose` adds a glued connector Visio has not
// placed yet, `loose: 3` the same one with its ends worked out.

const zlib = require('zlib');

const NS = 'xmlns="http://schemas.microsoft.com/office/visio/2012/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const REL = 'http://schemas.microsoft.com/visio/2010/relationships/';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const cell = (n, v) => `<Cell N="${n}" V="${v}"/>`;

function zip(files, { deflate = true } = {}) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const [name, text] of files) {
    const data = Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8');
    const body = deflate ? zlib.deflateRawSync(data) : data;
    const n = Buffer.from(name, 'utf8');
    const common = Buffer.alloc(26);   // version .. extra length, shared by both headers
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(deflate ? 8 : 0, 4);
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(body.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(n.length, 22);
    const sig = (v) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
    const local = Buffer.concat([sig(0x04034b50), common, n, body]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    central.push(Buffer.concat([sig(0x02014b50), Buffer.from([20, 0]), common, tail, n]));
    locals.push(local);
    at += local.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, dir, end]);
}

function pageXml(p) {
  const y = p.background ? 6 : 3;
  const picture = p.media
    ? `<Shape ID="2" Type="Foreign">${cell('PinX', 6)}${cell('PinY', 3)}${cell('Width', 1)}${cell('Height', 1)}` +
      `${cell('LocPinX', 0.5)}${cell('LocPinY', 0.5)}${cell('ImgWidth', 1)}${cell('ImgHeight', 1)}` +
      `<ForeignData ForeignType="${/\.emf$/i.test(p.media) ? 'EnhMetaFile' : 'Bitmap'}"><Rel r:id="rId1"/></ForeignData></Shape>`
    : '';
  return `<?xml version="1.0" encoding="utf-8"?><PageContents ${NS}><Shapes>` +
    `<Shape ID="1" Type="Shape">${cell('PinX', 3)}${cell('PinY', y)}${cell('Width', 2)}${cell('Height', 1)}` +
    `${cell('LocPinX', 1)}${cell('LocPinY', 0.5)}${cell('LinePattern', 1)}${cell('LineColor', '#1240e0')}${cell('LineWeight', 0.01)}` +
    `${cell('FillPattern', 1)}${cell('FillForegnd', '#dbeafe')}` +
    '<Section N="Geometry" IX="0"><Row T="RelMoveTo" IX="1"><Cell N="X" V="0"/><Cell N="Y" V="0"/></Row>' +
    [[1, 0], [1, 1], [0, 1], [0, 0]].map(([x, yy], i) =>
      `<Row T="RelLineTo" IX="${i + 2}"><Cell N="X" V="${x}"/><Cell N="Y" V="${yy}"/></Row>`).join('') +
    '</Section>' + (p.field
      ? `<Section N="Field"><Row ${p.field}="0">${cell('Value', esc(p.text))}</Row></Section><Text><fld IX="0">${esc(p.text)}</fld></Text>`
      : `<Text>${esc(p.text)}</Text>`) + `</Shape>${picture}` +
    (p.loose === undefined ? '' : '<Shape ID="9" Type="Shape">' + ['BeginX', 'BeginY', 'EndX', 'EndY'].map((n) =>
      `<Cell N="${n}" V="${p.loose}" F="_WALKGLUE(BegTrigger,EndTrigger,WalkPreference)"/>`).join('') + '</Shape>') +
    '</Shapes></PageContents>';
}

function makeVsdx(pages, opts = {}) {
  const ps = pages.map((p, i) => Object.assign({ id: i, nameU: p.name }, p));
  const rels = (items) => '<?xml version="1.0" encoding="utf-8"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    items.map(([type, target], i) => `<Relationship Id="rId${i + 1}" Type="${type}" Target="${target}"/>`).join('') +
    '</Relationships>';
  const files = [
    ['[Content_Types].xml', '<?xml version="1.0" encoding="utf-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'],
    ['_rels/.rels', rels([[REL + 'document', 'visio/document.xml']])],
    ['visio/document.xml', `<?xml version="1.0" encoding="utf-8"?><VisioDocument ${NS}><StyleSheets/></VisioDocument>`],
    ['visio/_rels/document.xml.rels', rels([[REL + 'pages', 'pages/pages.xml']])],
    ['visio/pages/pages.xml', `<?xml version="1.0" encoding="utf-8"?><Pages ${NS}>` + ps.map((p, i) =>
      `<Page ID="${p.id}" NameU="${esc(p.nameU)}" Name="${esc(p.name)}"${p.background ? ' Background="1"' : ''}` +
      `${p.backPage === undefined ? '' : ` BackPage="${p.backPage}"`}><PageSheet>${cell('PageWidth', 8.5)}${cell('PageHeight', 8)}` +
      `${cell('PageScale', 1)}${cell('DrawingScale', 1)}</PageSheet><Rel r:id="rId${i + 1}"/></Page>`).join('') + '</Pages>'],
    ['visio/pages/_rels/pages.xml.rels', rels(ps.map((p, i) => [REL + 'page', `page${i + 1}.xml`]))],
  ];
  ps.forEach((p, i) => {
    files.push([`visio/pages/page${i + 1}.xml`, pageXml(p)]);
    if (p.media) {
      files.push([`visio/pages/_rels/page${i + 1}.xml.rels`,
        rels([['http://schemas.openxmlformats.org/officeDocument/2006/relationships/image', '../media/' + p.media]])]);
      files.push(['visio/media/' + p.media, p.mediaBytes]);
    }
  });
  return zip(files, opts);
}

module.exports = { makeVsdx, zip };
