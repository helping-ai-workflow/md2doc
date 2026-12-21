'use strict';
// Coverage guard for the sharded click suites (test/tools/shard.js): for every
// shard count the CI workflow uses, and a few others, the shards of a suite
// are disjoint and their union is exactly the unsharded run, per engine.
// Lists the checks without starting a browser (MD2DOC_LIST=1), so it runs in
// `npm test`; the counts it prints are the coverage proof a sharding change
// quotes.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const shardTool = require('./tools/shard.js');
const segments = require('./tools/segments.js');
const SUITES = ['reader-click', 'editor-click'];
const ENGINES = ['chromium', 'webkit'];

function list(suite, extra) {
  const env = Object.assign({}, process.env, { MD2DOC_LIST: '1', MD2DOC_ENGINES: ENGINES.join(',') }, extra);
  delete env.MD2DOC_WORKERS;
  if (!extra.MD2DOC_SHARD) delete env.MD2DOC_SHARD;
  const out = execFileSync(process.execPath, [path.join(ROOT, 'test', suite + '.test.js')], { env, encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').filter(Boolean);
}

// The shard counts browser.yml runs, read from its matrix, so a change of the
// matrix is checked by this file without editing it.
function workflowShards() {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'browser.yml'), 'utf8');
  const found = {};
  for (const suite of SUITES) {
    const m = new RegExp('#\\s*shards:\\s*' + suite + '\\s*=\\s*(\\d+)').exec(yml);
    assert.ok(m, 'browser.yml names the shard count of ' + suite + ' in a "# shards: ' + suite + '=N" line');
    found[suite] = Number(m[1]);
    const shardList = /shard:\s*\[([^\]]*)\]/.exec(yml.slice(m.index));
    assert.ok(shardList, 'browser.yml has a shard matrix list after the ' + suite + ' shard count');
    const want = Array.from({ length: found[suite] }, (_, i) => String(i + 1));
    assert.deepStrictEqual(shardList[1].split(',').map((s) => s.trim()), want, suite + ' matrix lists shards 1..' + found[suite]);
    // The step that runs the suite (several suites can share one job) sets
    // MD2DOC_SHARD to <shard>/N in its own env.
    const runAt = yml.indexOf('run: node test/' + suite + '.test.js');
    assert.ok(runAt !== -1, 'browser.yml has a step running test/' + suite + '.test.js');
    const step = yml.slice(yml.lastIndexOf('- name:', runAt), runAt);
    const env = /MD2DOC_SHARD:\s*\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/.exec(step);
    assert.ok(env && Number(env[1]) === found[suite], suite + ' step sets MD2DOC_SHARD to <shard>/' + found[suite]);
  }
  return found;
}

const ci = workflowShards();
for (const suite of SUITES) {
  const whole = list(suite, {});
  const perEngine = {};
  for (const e of ENGINES) perEngine[e] = whole.filter((l) => l.startsWith(e + '\t')).length;
  assert.ok(perEngine.chromium > 0 && perEngine.webkit > 0, suite + ' lists checks in both engines');
  assert.strictEqual(new Set(whole).size, whole.length, suite + ': no check is listed twice');
  const counts = Array.from(new Set([2, 3, ci[suite]])).sort((a, b) => a - b);
  for (const n of counts) {
    const seen = [];
    const sizes = [];
    for (let i = 1; i <= n; i++) {
      const part = list(suite, { MD2DOC_SHARD: i + '/' + n });
      assert.ok(part.length > 0, suite + ' shard ' + i + '/' + n + ' is not empty');
      sizes.push(part.length);
      seen.push(...part);
    }
    assert.strictEqual(new Set(seen).size, seen.length, suite + ' ' + n + ' shards are disjoint');
    assert.deepStrictEqual(seen.slice().sort(), whole.slice().sort(), suite + ': the union of ' + n + ' shards is the unsharded run');
    console.log(suite + ': ' + n + ' shard(s) = ' + sizes.join(' + ') + ' = ' + seen.length +
      ' (chromium ' + perEngine.chromium + ' + webkit ' + perEngine.webkit + ')' + (n === ci[suite] ? '  <- browser.yml' : ''));
  }
}
// ── Workers inside a shard (MD2DOC_SHARD=i/N with MD2DOC_WORKERS=K) ─────────
// Selection is by index only (shard.js's inShard), so the arithmetic is the
// whole proof: for every N and K, the K children of shard i/N run exactly the
// indices of shard i/N, each once.
{
  const sel = (spec, n) => { const [a, b] = spec.split('/').map(Number); return Array.from({ length: n }, (_, i) => i).filter((i) => i % b === a - 1); };
  for (let n = 1; n <= 8; n++) for (let k = 1; k <= 4; k++) for (let i = 1; i <= n; i++) {
    const kids = [];
    for (let s = 1; s <= k; s++) kids.push(...sel(shardTool.childShard(s, k, { index: i, total: n }), 500));
    assert.strictEqual(new Set(kids).size, kids.length, 'workers of ' + i + '/' + n + ' x' + k + ' are disjoint');
    assert.deepStrictEqual(kids.sort((a, b) => a - b), sel(i + '/' + n, 500), 'workers of ' + i + '/' + n + ' x' + k + ' run exactly that shard');
  }
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'browser.yml'), 'utf8');
  for (const suite of SUITES) {
    const m = new RegExp('#\\s*workers:\\s*' + suite + '\\s*=\\s*(\\d+)\\s*\\n\\s*MD2DOC_WORKERS:\\s*(\\d+)').exec(yml);
    if (m) assert.strictEqual(m[1], m[2], 'browser.yml: the "# workers: ' + suite + '" note matches its MD2DOC_WORKERS');
  }
  console.log('workers inside a shard: N 1..8 x K 1..4 partition their shard exactly');
}

// ── The two long puppeteer suites (test/tools/segments.js) ───────────────────
// Their scenarios are numbered by the seg.scenario() gates the suite's function
// reaches, in source order. The listing runs that function with no browser and
// every scenario held back, so it also fails if any statement that prints ran
// without a gate (a scenario every shard would run).
const runSuites = require('./tools/run-suites.js');

function listLong(file, extra) {
  const env = Object.assign({}, process.env, { MD2DOC_LIST: '1' }, extra);
  for (const v of ['MD2DOC_WORKERS', 'MD2DOC_ONLY', 'MD2DOC_SHARD_CHILD']) delete env[v];
  if (!extra.MD2DOC_SHARD) delete env.MD2DOC_SHARD;
  const out = execFileSync(process.execPath, [path.join(ROOT, file)], { env, encoding: 'utf8', maxBuffer: 64 << 20 });
  return out.split('\n').filter(Boolean);
}

// ci.yml's matrix, one `- { run: '<part> + <part>' }` line per job, each part
// `<group>[ i/N][ xK]`, read by run-suites.js's own parser (the one the job
// runs), so the parts below are exactly what CI runs. Flattened: one entry
// per part, whichever job it is in.
function ciJobs() {
  const yml = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'ci.yml'), 'utf8');
  const lines = [];
  const re = /^\s*-\s*\{\s*run:\s*'([^']*)'\s*\}\s*$/gm;
  let m;
  while ((m = re.exec(yml))) lines.push(m[1]);
  assert.ok(lines.length > 0, "ci.yml lists its test jobs as \"- { run: '…' }\" lines");
  assert.ok(/node test\/tools\/run-suites\.js --run "\$\{\{ matrix\.run \}\}"/.test(yml), 'ci.yml runs each matrix line through run-suites.js --run');
  const all = runSuites.groups();
  const parts = [];
  for (const line of lines) parts.push(...runSuites.parseRun(line, all));
  console.log('ci.yml: ' + lines.length + ' test job(s): ' + lines.join(' | '));
  return parts;
}

const jobs = ciJobs();
const groupNames = Object.keys(runSuites.groups());
assert.deepStrictEqual(Array.from(new Set(jobs.map((j) => j.group))).sort(), groupNames.slice().sort(),
  'ci.yml runs every group of run-suites.js, and no other');
assert.strictEqual(jobs.filter((j) => j.group === 'main').length, 1, 'ci.yml runs main once');
assert.strictEqual(jobs.find((j) => j.group === 'main').shard, null, 'main is not split into shards');

for (const group of Object.keys(runSuites.LONG)) {
  const file = runSuites.LONG[group];
  const src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  let gates = 0;
  for (let at = src.indexOf("seg.scenario('"); at !== -1; at = src.indexOf("seg.scenario('", at + 1)) gates++;
  const whole = listLong(file, {});
  assert.strictEqual(whole.length, gates, file + ': each of its ' + gates + ' seg.scenario() gates is reached exactly once');
  assert.deepStrictEqual(whole.map((l) => Number(l.split('\t')[0])), whole.map((_, i) => i), file + ': scenarios are numbered 0..n-1 in order');
  // A cost table (test/tools/shard-costs/<suite>.json) names only scenarios
  // that exist: a renamed or removed one would hold a stale place in the cost
  // order. Re-measure (test/tools/shard-costs.js) or rename the key.
  const costs = segments.costTable(path.basename(file, '.test.js'));
  const nameOf = (l) => l.slice(l.indexOf('\t') + 1);
  if (costs) {
    const names = new Set(whole.map(nameOf));
    assert.deepStrictEqual(Object.keys(costs).filter((n) => !names.has(n)), [], file + ': every name in its cost table is a scenario');
    assert.ok(Object.values(costs).every((s) => typeof s === 'number' && s >= 0), file + ': cost table values are seconds');
    console.log(group + ': cost table times ' + Object.keys(costs).length + ' of ' + whole.length + ' scenarios');
  }

  const mine = jobs.filter((j) => j.group === group);
  const ciN = mine[0].shard ? mine[0].shard.total : 1;
  assert.ok(mine.every((j) => (j.shard ? j.shard.total : 1) === ciN), group + ': every ci.yml job uses the same shard count');
  assert.deepStrictEqual(mine.map((j) => (j.shard ? j.shard.index : 1)).sort((a, b) => a - b), Array.from({ length: ciN }, (_, i) => i + 1),
    group + ': ci.yml runs shards 1..' + ciN + ', each once');

  for (const n of Array.from(new Set([2, 3, ciN])).filter((x) => x > 1).sort((a, b) => a - b)) {
    const seen = [];
    const sizes = [];
    const costsOf = [];
    for (let i = 1; i <= n; i++) {
      const part = listLong(file, { MD2DOC_SHARD: i + '/' + n });
      assert.ok(part.length > 0, file + ' shard ' + i + '/' + n + ' is not empty');
      sizes.push(part.length);
      if (costs) costsOf.push(Math.round(part.reduce((s, l) => s + (costs[nameOf(l)] || 0), 0)));
      seen.push(...part);
    }
    assert.strictEqual(new Set(seen).size, seen.length, file + ': ' + n + ' shards are disjoint');
    assert.deepStrictEqual(seen.slice().sort(), whole.slice().sort(), file + ': the union of ' + n + ' shards is the unsplit run');
    console.log(group + ': ' + n + ' shard(s) = ' + sizes.join(' + ') + ' = ' + seen.length + ' scenarios' + (n === ciN ? '  <- ci.yml' : '')
      + (costs ? ', measured seconds ' + costsOf.join(' / ') : ''));
  }

  // A ci.yml job's workers split its shard again (test/tools/shard.js's
  // childShard): their union must be exactly that shard.
  for (const j of mine) {
    if (j.workers <= 1) continue;
    const own = j.shard ? listLong(file, { MD2DOC_SHARD: j.shard.index + '/' + j.shard.total }) : whole;
    const kids = [];
    for (let s = 1; s <= j.workers; s++) kids.push(...listLong(file, { MD2DOC_SHARD: shardTool.childShard(s, j.workers, j.shard) }));
    assert.strictEqual(new Set(kids).size, kids.length, group + ' ' + (j.shard ? j.shard.index + '/' + j.shard.total : '') + ': its ' + j.workers + ' workers are disjoint');
    assert.deepStrictEqual(kids.slice().sort(), own.slice().sort(), group + ': the ' + j.workers + ' workers of a ci.yml job run exactly its shard');
  }
  console.log(group + ': ' + whole.length + ' scenarios, ci.yml ' + mine.length + ' job(s) x ' + mine.map((j) => j.workers).join('/') + ' worker(s)');
}

console.log('shard-partition.test.js OK');
