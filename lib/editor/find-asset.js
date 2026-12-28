'use strict';
// The file the user picked, found again on disk. A browser hands the page a
// file's name and bytes, never its path, so POST /api/asset could only copy:
// picking a file that already lies beside the document wrote it a second time
// (assets/a-2.png). This looks for the very same bytes under the document's
// folder; the page then references that file instead.
//
// Breadth first, `assets/` before its siblings, and bounded (entries and
// time): a document may sit in a folder as large as a home directory, or on a
// slow network path. Past the bounds the answer is "not found", and the file
// is copied as before. Hidden folders, node_modules and symbolic links are
// not entered. The file must carry the picked name: another name elsewhere is
// another file that happens to hold the same bytes. Only in `assets/` may the
// name differ, where an earlier copy of the pick may be called `a-2.png`.
const fs = require('fs');
const path = require('path');

const MAX_ENTRIES = 20000;
const MAX_MS = 1500;

// `ext` is the extension the picked file would be stored under ('.png'), so
// the renderer reads what is found exactly as it would read the copy.
function sameExt(name, ext) {
  const e = path.extname(name).toLowerCase();
  return e === ext || (ext === '.jpg' && e === '.jpeg');
}

// The path relative to `baseDir` with forward slashes, or null.
function findSameFile(baseDir, buf, pickedName, ext, limits) {
  const maxEntries = (limits && limits.maxEntries) || MAX_ENTRIES;
  const deadline = Date.now() + ((limits && limits.maxMs) || MAX_MS);
  const wanted = String(pickedName || '').toLowerCase();
  const queue = [''];
  let seen = 0;
  let found = null;
  while (queue.length) {
    const rel = queue.shift();
    let entries;
    try { entries = fs.readdirSync(path.join(baseDir, rel), { withFileTypes: true }); } catch (e) { continue; }
    const dirs = [];
    for (const d of entries) {
      seen += 1;
      if (seen > maxEntries || Date.now() > deadline) return found;
      const childRel = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) {
        if (d.name[0] !== '.' && d.name !== 'node_modules') dirs.push(childRel);
        continue;
      }
      if (!d.isFile() || !sameExt(d.name, ext)) continue;
      const isNamed = d.name.toLowerCase() === wanted;
      if (!isNamed && (found || childRel.indexOf('assets/') !== 0)) continue;
      const abs = path.join(baseDir, childRel);
      try {
        if (fs.statSync(abs).size !== buf.length || !fs.readFileSync(abs).equals(buf)) continue;
      } catch (e) { continue; }
      if (isNamed) return childRel;
      found = childRel;
    }
    if (!rel) dirs.sort((a, b) => (b === 'assets') - (a === 'assets'));
    queue.push(...dirs);
  }
  return found;
}

module.exports = { findSameFile };
