'use strict';
// What a document's own HTML leaves open (a `<table>` or a `<b>` with no end, a
// comment never closed) goes on over everything after it, the tools of a review copy
// included. closersFor(html) -> the end tags that close it. Pure.

// Inside these there are no tags, only their own end.
const RAW = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'noscript']);
// These reach over `</main>` when left open; any other is closed by it.
const REACH = new Set(['a', 'b', 'big', 'code', 'em', 'font', 'i', 'nobr', 's', 'small', 'strike', 'strong', 'tt', 'u',
  'table', 'select', 'button', 'template', 'object', 'applet', 'marquee', 'svg', 'math', 'caption', 'td', 'th']);

// From behind a tag's name to behind its `>`; an open quote that is never closed in `quote`.
function endOfTag(html, i) {
  let value = false; // right after a `=`
  for (; i < html.length; i++) {
    const c = html[i];
    if (c === '>') return { end: i + 1 };
    if (value && (c === '"' || c === "'")) {
      i = html.indexOf(c, i + 1);
      if (i < 0) return { end: -1, quote: c };
      value = false;
    } else if (!/\s/.test(c)) value = c === '=';
  }
  return { end: -1, quote: '' };
}

function closersFor(html) {
  const lower = html.replace(/[A-Z]/g, (c) => c.toLowerCase()); // toLowerCase() makes two characters of an İ
  const open = [];
  let out = '';
  for (let i = lower.indexOf('<'); i >= 0; i = lower.indexOf('<', i)) {
    if (lower.startsWith('<!--', i)) {
      const m = /^<!--(?:-?>|[\s\S]*?--!?>)/.exec(lower.slice(i, i + 6)) || null;
      const to = m ? i + m[0].length : Math.min(...['-->', '--!>'].map((e) => { const k = lower.indexOf(e, i + 4); return k < 0 ? Infinity : k + e.length; }));
      if (to === Infinity) { out = '-->'; break; }
      i = to;
      continue;
    }
    const name = (/^<\/?([a-z][^\s/>]*)/.exec(lower.slice(i, i + 40)) || [])[1];
    if (!name) { // `<!doctype`, `<?x`, `</ `: to the next `>`; a bare `<` is a letter
      if (!/[!?/]/.test(lower[i + 1] || '')) { i++; continue; }
      const gt = lower.indexOf('>', i);
      if (gt < 0) { out = '>'; break; }
      i = gt + 1;
      continue;
    }
    const closing = lower[i + 1] === '/';
    const { end, quote } = endOfTag(html, i + 1 + (closing ? 1 : 0) + name.length);
    if (end < 0) { out = quote + '>'; if (RAW.has(name) && !closing) out += '</' + name + '>'; else if (REACH.has(name) && !closing) open.push(name); break; }
    i = end;
    if (closing) {
      const k = open.lastIndexOf(name);
      if (k >= 0) open.splice(k, 1);
    } else if (RAW.has(name)) {
      const to = new RegExp('</' + name + '[\\s/>]', 'g');
      to.lastIndex = end;
      const m = to.exec(lower);
      if (!m) { out = '</' + name + '>'; break; }
      i = m.index + 2 + name.length;
    } else if (REACH.has(name) && !(/\/\s*>$/.test(html.slice(i - 3, i)) && /^(?:svg|math)$/.test(name))) open.push(name);
  }
  return out + open.reverse().map((n) => '</' + n + '>').join('');
}

module.exports = { closersFor };
