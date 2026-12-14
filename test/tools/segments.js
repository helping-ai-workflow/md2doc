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
// process runs is test/tools/shard.js's round-robin over that index:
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
// What the gate does NOT do is make a scenario independent of the ones before
// it: that is the scenario's own job. Each one builds its own server, page and
// fixture; the declarations between scenarios (helpers, fixture text) are
// evaluated in every shard. A pair that shares state (one writes what the next
// reads) is ONE scenario: the second statement is gated with seg.also().
const shard = require('./shard.js');

const TALLY = '##md2doc-shard ';

function create(suite) {
  const only = process.env.MD2DOC_ONLY || '';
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
      last = shard.inShard(i) && (!only || name.includes(only));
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

module.exports = { create, forkOrRun };
