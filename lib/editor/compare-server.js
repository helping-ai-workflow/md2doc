'use strict';
// 比較版本 on the server (docs/claude/compare.md): which old versions there are,
// the page of one comparison, and that page for 匯出. What is compared is the text
// the page posts, saved or not; nothing here writes the document.
const { comparePage } = require('../compare-page.js');
const oldVersions = require('./old-versions.js');
const plain = (text) => String(text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');

const ROUTES = ['/api/compare', '/api/compare/file', '/api/compare/export'];
const PAGES_KEPT = 8;   // the one shown, the next one being put in its place, and a second tab's
const FILES_KEPT = 8;
// How far back the first look goes for a version that differs from the text.
const LOOK_BACK = 30;

// The second line of a version in the list.
function noteOf(v) {
  const at = new Date(v.date);
  const day = Number.isNaN(at.getTime()) ? '' : (at.getFullYear() === new Date().getFullYear() ? '' : at.getFullYear() + ' 年 ') + (at.getMonth() + 1) + ' 月 ' + at.getDate() + ' 日';
  return (v.kind === 'sent' ? [day, '送出審閱'] : ['Git', day, v.author]).filter(Boolean).join('，');
}
const nameOf = (v) => v.name || '（沒有名稱）';

function keep(map, key, value, max) {
  map.set(key, value);
  while (map.size > max) map.delete(map.keys().next().value);
}

function create({ fileOf, browserRef, drawioMemo, mermaidMemo, exportTarget }) {
  const pages = new Map();     // n -> { html, theme, old, text, docPath }
  const files = new Map();     // 'file:n' -> { id, kind, name, text }, the .md picked by hand
  let seq = 0;
  const bad = (error) => ({ status: 400, body: { error } });

  function read(docPath, id) {
    if (!/^file:/.test(id)) return oldVersions.readVersion(docPath, id);
    const f = files.get(id);
    return f ? Object.assign({ picture: async () => null }, f) : null;
  }
  // With none asked for: what was sent last, or else the newest one that differs.
  async function first(docPath, list, text) {
    const now = plain(text);
    let any = null;
    for (const v of list.slice(0, LOOK_BACK)) {
      const old = await read(docPath, v.id);
      if (!old || old.unreadable) continue;
      if (plain(old.text) !== now) return old;
      any = any || old;
    }
    return any;
  }

  async function open(body, docPath) {
    if (typeof body.text !== 'string') return bad('text must be a string');
    const list = await oldVersions.listVersions(docPath);
    const old = typeof body.version === 'string' ? await read(docPath, body.version) : await first(docPath, list, body.text);
    if (old && old.unreadable) return { status: 415, body: { error: 'not-utf8', message: '「' + nameOf(old) + '」不是 UTF-8 文字檔，無法比較。' } };
    const picked = [...files.values()].filter((f) => f.docPath === docPath).reverse();
    const versions = list.map((v) => ({ id: v.id, name: nameOf(v), note: noteOf(v) })).concat(picked.map((f) => ({ id: f.id, name: f.name, note: '另一個檔案' })));
    if (!old && typeof body.version === 'string') return { status: 404, body: { error: 'unknown version', versions } };
    // No version at all: the document as it is, and the picker to choose another file.
    const side = old ? Object.assign({}, old, { name: nameOf(old) }) : { id: null, name: null, text: body.text };
    const page = await comparePage({ old: side, newText: body.text, docPath, live: true, browserRef, drawioMemo, mermaidMemo });
    const n = String(++seq);
    keep(pages, n, { html: page.html, theme: body.theme === 'dark' ? 'dark' : 'light', old: side, text: body.text, docPath }, PAGES_KEPT);
    return { body: {
      page: '/compare/' + n, n, version: side.id, versions,
      // `asIs`: words and numbers go back as the old version has them. Where a whole
      // section or figure comes or goes, the numbers after it follow, as in any edit.
      changes: page.changes.map((c) => ({ id: c.id, edit: c.edit, asIs: c.type === 'mod' || c.type === 'num' })),
    } };
  }

  return {
    page: (n) => pages.get(n) || null,
    async post(route, body) {
      const docPath = body && Number.isInteger(body.fileId) ? fileOf(body.fileId) : null;
      if (!docPath) return bad('fileId must be an index into the open file list');
      if (route === '/api/compare/file') {
        if (typeof body.text !== 'string' || typeof body.name !== 'string') return bad('name and text must be strings');
        const id = 'file:' + (++seq);
        keep(files, id, { id, kind: 'file', name: body.name.slice(0, 200), text: body.text, docPath }, FILES_KEPT);
        return { body: { id } };
      }
      if (route === '/api/compare/export') {
        const p = pages.get(String(body.n));
        if (!p) return { status: 404, body: { error: 'unknown comparison' } };
        if (body.format !== 'pdf' && body.format !== 'html') return bad('format must be pdf or html');
        const page = await comparePage({ old: p.old, newText: p.text, docPath: p.docPath, live: false, browserRef, drawioMemo, mermaidMemo });
        return { job: { docPath: p.docPath, text: page.html, page: true, format: body.format, target: exportTarget(p.docPath, body.format, { temp: body.temp === true, suffix: '（版本比較）' }) } };
      }
      return open(body, docPath);
    },
  };
}

module.exports = { create, ROUTES };
