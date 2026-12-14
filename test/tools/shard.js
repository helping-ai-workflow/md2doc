'use strict';
// Splitting a click suite's checks across processes, for speed only: every
// check still runs, in every engine it ran in before, exactly once.
//
//   MD2DOC_SHARD=i/N   run only the checks whose index in the suite's `checks`
//                      array is congruent to i-1 mod N (1-based i). Round-robin,
//                      not contiguous, so neighbouring checks, which tend to be
//                      alike in cost (a run of wave checks, a run of table
//                      checks), spread over every shard. CI's browser.yml runs
//                      one shard per job.
//   MD2DOC_WORKERS=K   the parent forks K children of the same file, child i
//                      with MD2DOC_SHARD=i/K, and prints their output in shard
//                      order (shard 1 live, the others as soon as every shard
//                      before them has finished). Unset: see workerCount().
//                      With MD2DOC_SHARD=i/N set as well (a CI job that runs
//                      several workers on its runner), child s of K runs shard
//                      (i + N*(s-1))/(N*K): the K children split exactly the
//                      checks of shard i/N between them, round-robin again.
//   MD2DOC_LIST=1      print one line per check that would run
//                      (`<engine>\t<index>\t<name>`) and exit without starting a
//                      browser. test/shard-partition.test.js uses it to prove
//                      that the shards of every N are disjoint and that their
//                      union is the unsharded run.
//
// The selection is by the check's index in registration order, which is the
// file's source order and depends on nothing at run time, so the same N always
// gives the same partition.
const os = require('os');
const { spawn } = require('child_process');

function parseShard(s) {
  if (!s) return null;
  const m = /^\s*(\d+)\s*\/\s*(\d+)\s*$/.exec(s);
  if (!m) throw new Error('MD2DOC_SHARD must look like i/N, got ' + JSON.stringify(s));
  const index = Number(m[1]); const total = Number(m[2]);
  if (!(total >= 1 && index >= 1 && index <= total)) throw new Error('MD2DOC_SHARD out of range: ' + s);
  return { index, total };
}

const SHARD = parseShard(process.env.MD2DOC_SHARD);
const LISTING = process.env.MD2DOC_LIST === '1';
// Set by forkWorkers on its children: an empty shard (a name filter that
// matched only checks of other shards) is then not an error of its own.
const CHILD = process.env.MD2DOC_SHARD_CHILD === '1';

function inShard(i) { return !SHARD || i % SHARD.total === SHARD.index - 1; }

// The checks of `checks` this process runs in `engine`, as { c, i } pairs.
function selected(checks, engine, only) {
  const out = [];
  checks.forEach((c, i) => {
    if (only && !c.name.includes(only)) return;
    if (c.opts && c.opts.engines && c.opts.engines.indexOf(engine) === -1) return;
    if (!inShard(i)) return;
    out.push({ c, i });
  });
  return out;
}

// MD2DOC_LIST=1: print what would run and exit 0.
function listAndExit(checks, engines, only) {
  const lines = [];
  for (const engine of engines) for (const { c, i } of selected(checks, engine, only)) lines.push(engine + '\t' + i + '\t' + c.name);
  process.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''), () => process.exit(0));
}

// One worker per core, at most four. Measured on the 4-core cloud container
// (2026-12-11, editor-click, every check green in each run): Chromium 1741
// checks in one process 4654 s, 1742 checks with 2 workers 2360 s, with 4
// workers 1242 s; WebKit 1727 checks with 4 workers 1348 s. More than four was
// never measured, so it is not the default; set MD2DOC_WORKERS to try it.
function defaultWorkers() { return Math.max(1, Math.min(4, os.cpus().length)); }

// `fallback` is the count when MD2DOC_WORKERS is unset and no MD2DOC_SHARD is
// given: one per core for the click suites (defaultWorkers()), 1 for the long
// puppeteer suites, which `npm test` and run-suites.js already run beside
// other work.
function workerCount(fallback) {
  if (LISTING || CHILD) return 1;
  const v = process.env.MD2DOC_WORKERS;
  if (v === undefined || v === '') return SHARD ? 1 : (fallback === undefined ? defaultWorkers() : fallback);
  const n = Number(v);
  if (!(Number.isInteger(n) && n >= 1)) throw new Error('MD2DOC_WORKERS must be a positive integer, got ' + JSON.stringify(v));
  return n;
}

// The shard child s (1-based) of k runs: s/k, or inside a shard i/N (this
// process's own, or `parent`), the (i + N*(s-1))/(N*k) that splits shard i/N's
// checks k ways.
function childShard(s, k, parent) {
  const p = parent === undefined ? SHARD : parent;
  return p ? (p.index + p.total * (s - 1)) + '/' + (p.total * k) : s + '/' + k;
}

// The line a child prints last, read back by the parent.
const TALLY = '##md2doc-shard ';
function printTally(ran, failed) { console.log(TALLY + JSON.stringify({ shard: SHARD && (SHARD.index + '/' + SHARD.total), ran, failed })); }

// Runs `file` K times in parallel (K = workerCount()) and resolves to
// { ran, failed, code } summed over the children; resolves to null when K is 1,
// which tells the caller to run its checks itself.
async function forkWorkers(file, label, fallback) {
  const k = workerCount(fallback);
  if (k <= 1) return null;
  const t0 = Date.now();
  console.log(label + ': ' + k + ' workers (MD2DOC_WORKERS), round-robin shards' + (SHARD ? ' of shard ' + SHARD.index + '/' + SHARD.total : ''));
  const kids = [];
  for (let s = 1; s <= k; s++) {
    const env = Object.assign({}, process.env, { MD2DOC_SHARD: childShard(s, k), MD2DOC_SHARD_CHILD: '1' });
    delete env.MD2DOC_WORKERS;
    const child = spawn(process.execPath, [file].concat(process.argv.slice(2)), { env, stdio: ['ignore', 'pipe', 'pipe'] });
    const kid = { s, text: '', out: 0, done: null, live: false };
    const take = (buf) => { kid.text += buf.toString('utf8'); if (kid.live) flush(kid, false); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    kid.done = new Promise((resolve) => child.on('close', (code, sig) => resolve(code === null ? 128 + (os.constants.signals[sig] || 0) : code)));
    kids.push(kid);
  }
  // Writes the kid's complete lines not written yet (all of it once it has
  // exited), leaving out its tally line.
  function flush(kid, all) {
    const end = all ? kid.text.length : kid.text.lastIndexOf('\n') + 1;
    if (end <= kid.out) return;
    const lines = kid.text.slice(kid.out, end).split('\n');
    kid.out = end;
    process.stdout.write(lines.filter((l) => !l.startsWith(TALLY)).join('\n'));
  }
  let ran = 0; let failed = 0; let code = 0;
  for (const kid of kids) {
    kid.live = true; flush(kid, false);
    const c = await kid.done;
    flush(kid, true);
    const line = kid.text.split('\n').reverse().find((l) => l.startsWith(TALLY));
    if (!line) {
      console.log('\nFAIL shard ' + childShard(kid.s, k) + ' exited ' + c + ' without a tally (it crashed before its last check)');
      code = 1; continue;
    }
    const t = JSON.parse(line.slice(TALLY.length));
    ran += t.ran; failed += t.failed;
    if (c !== 0 && !t.failed) { console.log('\nFAIL shard ' + childShard(kid.s, k) + ' exited ' + c); code = 1; }
  }
  if (failed) code = 1;
  console.log(label + ': ' + k + ' workers finished in ' + Math.round((Date.now() - t0) / 1000) + 's');
  return { ran, failed, code };
}

module.exports = { SHARD, LISTING, CHILD, parseShard, inShard, selected, listAndExit, forkWorkers, printTally, workerCount, defaultWorkers, childShard };
