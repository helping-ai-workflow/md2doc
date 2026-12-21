'use strict';
// Splitting a long puppeteer suite (editor-journey, editor-client-runtime)
// into segments, for speed only: every scenario still runs exactly once.
//
// The two suites run their scenarios in one sequence inside one function, and
// that is kept: each scenario is still a plain block of that function, run in
// source order, and the first throw still ends the run (CLAUDE.md, "The Two Long
// Puppeteer Suites"). What is added is a gate in front of each scenario:
//
//   if (seg.scenario('name')) {          // a scenario of its own
//     ...
//   }
//   if (seg.also()) console.log('… OK'); // a further statement of the same one
//
// seg.scenario() numbers the scenarios in the order the function reaches them
// (source order: no gate sits in a loop or a branch) and answers whether this
// process runs that one; seg.also() repeats the last answer. Which scenarios a
// process runs is test/tools/shard.js's round-robin over that index, unless the
// suite has a cost table (below):
//
//   MD2DOC_SHARD=i/N   scenarios i-1, i-1+N, … (CI runs one shard per job)
//   MD2DOC_WORKERS=K   fork K shards of the file and print their output in
//                      order (inside an MD2DOC_SHARD, K shards of that shard)
//   MD2DOC_LIST=1      print `<index>\t<name>` per scenario of the shard and
//                      exit without a browser; nothing else may print, so a
//                      scenario left without a gate (which would run in every
//                      shard) fails the listing that test/shard-partition.test.js
//                      takes
//   MD2DOC_ONLY=text   only the scenarios whose name contains `text`
//   MD2DOC_TIMES=1     print `##md2doc-time <seconds>\t<index>\t<name>` after each
//                      scenario (how the shard counts in ci.yml were chosen)
//
// Cost table (test/tools/shard-costs/<suite>.json, since the runtime shard
// balance): measured seconds per scenario name. With one, MD2DOC_SHARD=i/N runs
// bin i of a greedy split into N bins: the measured scenarios, heaviest first
// (ties by name), each into the bin with the least seconds so far (ties: the
// lowest bin); then every scenario the table does not name (a new one, not
// measured yet), in source order, into the least-loaded bin at that point,
// weighing the table's median (its default weight). The split depends only on
// the table, N and the names the function reaches, all fixed, so every process
// computes the same bins and a scenario runs in exactly one shard of any N.
// Round-robin by index had put runtime's two heaviest scenarios in one shard
// of 3 (566 s against 284 / 295 s). Only the selection changes: inside a shard
// the scenarios still RUN in source order, MD2DOC_LIST still prints the source
// index, MD2DOC_ONLY still filters by name. Not composable: a worker split of
// a shard (shard.js's childShard, i/N split K ways as (i + N*(s-1))/(N*K)) is
// a bin of the N*K split, not a part of bin i/N, so shard-partition.test.js
// fails if ci.yml ever asks for one on a suite with a table; run more shards
// instead. Re-measure with test/tools/shard-costs.js.
//
// What the gate does NOT do is make a scenario independent of the ones before
// it: that is the scenario's own job. Each one builds its own server, page and
// fixture; the declarations between scenarios (helpers, fixture text) are
// evaluated in every shard. A pair that shares state (one writes what the next
// reads) is ONE scenario: the second statement is gated with seg.also().
const fs = require('fs');
const path = require('path');
const shard = require('./shard.js');

// The suite's cost table ({ scenario name: seconds }), or null.
function costTable(suite) {
  const file = path.join(__dirname, 'shard-costs', suite + '.json');
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8')).seconds;
}

// binOf(name) for a greedy split of `table` into `total` bins (0-based), or
// null without a table (round-robin by index). Unmeasured names are placed as
// they are first asked for, which is source order in every process.
function binner(table, total) {
  if (!table) return null;
  const load = new Array(total).fill(0);
  const least = () => { let m = 0; for (let k = 1; k < total; k++) if (load[k] < load[m]) m = k; return m; };
  const bin = new Map();
  const names = Object.keys(table).sort((a, b) => (table[b] - table[a]) || (a < b ? -1 : a > b ? 1 : 0));
  for (const n of names) { const m = least(); bin.set(n, m); load[m] += table[n]; }
  const vals = names.map((n) => table[n]).sort((a, b) => a - b);
  const fallback = vals.length ? vals[Math.floor(vals.length / 2)] : 1;
  return (name) => {
    if (!bin.has(name)) { const m = least(); bin.set(name, m); load[m] += fallback; }
    return bin.get(name);
  };
}

const TALLY = '##md2doc-shard ';

function create(suite) {
  const only = process.env.MD2DOC_ONLY || '';
  const binOf = shard.SHARD ? binner(costTable(suite), shard.SHARD.total) : null;
  const inShard = (name, i) => (binOf ? binOf(name) === shard.SHARD.index - 1 : shard.inShard(i));
  const listed = [];
  let count = 0;
  let ran = 0;
  let last = false;
  const t0 = performance.now();
  const times = process.env.MD2DOC_TIMES === '1';
  let open = null;
  const closeTimer = () => {
    if (open) console.log('##md2doc-time ' + ((performance.now() - open.at) / 1000).toFixed(1) + '\t' + open.i + '\t' + open.name);
    open = null;
  };
  if (shard.LISTING) {
    // Nothing but the listing may print: output here means a statement ran that
    // no gate holds back, i.e. a scenario that every shard would run.
    for (const k of ['log', 'info', 'warn', 'error']) {
      console[k] = (...a) => { throw new Error(suite + ': output outside a gated scenario while listing: ' + a.join(' ')); };
    }
  }
  return {
    listing: shard.LISTING,
    scenario(name) {
      const i = count++;
      if (times) closeTimer();
      last = inShard(name, i) && (!only || name.includes(only));
      if (last && shard.LISTING) { listed.push(i + '\t' + name); last = false; }
      if (last) ran++;
      if (last && times) open = { i, name, at: performance.now() };
      return last;
    },
    also() { return last; },
    // At the end of the suite's function: reaching it is the proof that every
    // scenario this process selected ran to the end without a throw.
    done() {
      if (shard.LISTING) {
        process.stdout.write(listed.join('\n') + (listed.length ? '\n' : ''), () => process.exit(0));
        return new Promise(() => {});
      }
      if (times) closeTimer();
      if (only && !ran && !shard.CHILD) throw new Error(suite + ': no scenario matched MD2DOC_ONLY=' + JSON.stringify(only));
      const where = shard.SHARD ? ' (shard ' + shard.SHARD.index + '/' + shard.SHARD.total + ')' : '';
      console.log(suite + ': ' + ran + ' of ' + count + ' scenarios ran' + where + ' in ' + Math.round((performance.now() - t0) / 1000) + 's');
      if (shard.SHARD) console.log(TALLY + JSON.stringify({ shard: shard.SHARD.index + '/' + shard.SHARD.total, ran, failed: 0 }));
      return Promise.resolve();
    },
  };
}

// Run at the top of the suite, before its browser: with MD2DOC_WORKERS > 1,
// forks the workers, waits for them and exits with their verdict; otherwise
// returns and this process runs its own shard. Default: one worker.
async function forkOrRun(file, suite) {
  if (shard.LISTING) return;
  const r = await shard.forkWorkers(file, suite, 1);
  if (!r) return;
  if (r.code) { console.error(suite + ': a worker failed (' + r.ran + ' scenarios reported by the workers that finished)'); process.exit(1); }
  console.log(suite + ': ' + r.ran + ' scenarios ran in the workers');
  process.exit(0);
}

module.exports = { create, forkOrRun, costTable, binner };
