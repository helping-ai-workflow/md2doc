'use strict';
// Writes a long suite's cost table, test/tools/shard-costs/<suite>.json, from
// which test/tools/segments.js splits the suite into shards of about equal
// measured seconds (a greedy split, heaviest first).
//
//   node test/tools/shard-costs.js <suite> <log> [<log> …]
//
// <suite> is the file's name without .test.js (editor-client-runtime). Each
// <log> is the output of a run with MD2DOC_TIMES=1, e.g.
//
//   MD2DOC_TIMES=1 npm run test:parallel > run1.log 2>&1
//
// whose `##md2doc-time <seconds>\t<index>\t<name>` lines carry no suite name
// (test:parallel prints both long suites into one log), so only the names that
// the suite's own listing (MD2DOC_LIST=1) prints are kept. A scenario timed in
// several logs gets the mean. Measure under the load the split is for (the
// gate's test:parallel): the proportions matter, not the absolute seconds.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const [suite, ...logs] = process.argv.slice(2);
if (!suite || !logs.length) {
  console.error('usage: node test/tools/shard-costs.js <suite> <log> [<log> …]');
  process.exit(2);
}
const file = path.join(__dirname, '..', suite + '.test.js');
const env = Object.assign({}, process.env, { MD2DOC_LIST: '1' });
for (const v of ['MD2DOC_SHARD', 'MD2DOC_WORKERS', 'MD2DOC_ONLY', 'MD2DOC_SHARD_CHILD']) delete env[v];
const names = execFileSync(process.execPath, [file], { env, encoding: 'utf8', maxBuffer: 64 << 20 })
  .split('\n').filter(Boolean).map((l) => l.slice(l.indexOf('\t') + 1));
const known = new Set(names);

const sum = new Map();
for (const log of logs) {
  for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
    const m = /##md2doc-time ([\d.]+)\t\d+\t(.*)$/.exec(line);
    if (!m || !known.has(m[2])) continue;
    const s = sum.get(m[2]) || { t: 0, n: 0 };
    s.t += Number(m[1]); s.n++;
    sum.set(m[2], s);
  }
}
const seconds = {};
for (const n of names) if (sum.has(n)) seconds[n] = Math.round((sum.get(n).t / sum.get(n).n) * 10) / 10;
const missing = names.filter((n) => !sum.has(n));
const out = {
  about: 'Measured seconds per scenario (MD2DOC_TIMES=1), read by test/tools/segments.js to split the suite '
    + 'into shards of about equal seconds. Regenerate: node test/tools/shard-costs.js ' + suite + ' <log>… (see docs/claude/browser-tests.md).',
  seconds,
};
const dest = path.join(__dirname, 'shard-costs', suite + '.json');
fs.mkdirSync(path.dirname(dest), { recursive: true });
fs.writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.log(suite + ': ' + Object.keys(seconds).length + ' of ' + names.length + ' scenarios timed, from ' + logs.length + ' log(s) → ' + path.relative(process.cwd(), dest));
if (missing.length) console.log('not timed (each weighs the median, placed in source order after the timed ones): ' + missing.join(' | '));
