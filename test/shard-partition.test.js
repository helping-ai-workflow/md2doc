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
    const env = /MD2DOC_SHARD:\s*\$\{\{\s*matrix\.shard\s*\}\}\/(\d+)/.exec(yml.slice(m.index));
    assert.ok(env && Number(env[1]) === found[suite], suite + ' job sets MD2DOC_SHARD to <shard>/' + found[suite]);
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
console.log('shard-partition.test.js OK');
