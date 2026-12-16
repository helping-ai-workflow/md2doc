'use strict';
// Runs the files of package.json's `test` script in groups, so the two long
// puppeteer suites can run beside everything else instead of after it.
//
//   node test/tools/run-suites.js --group <name>   one group, its files in
//        script order, stopping at the first file that fails (as `&&` does)
//   node test/tools/run-suites.js --parallel       every group at once, one
//        process each; the first group's output live, the others' as soon as
//        every group before them has finished; exit 1 if any group failed
//   node test/tools/run-suites.js --run '<part> + <part> …'
//        the named parts side by side, one process each, as --parallel does;
//        a part is `<group>[ i/N][ xK]`: shard i/N of a LONG group with K
//        workers (MD2DOC_SHARD / MD2DOC_WORKERS for that part only). One CI
//        job of ci.yml is one such line (parseRun below;
//        test/shard-partition.test.js reads the same lines)
//   node test/tools/run-suites.js --list           the groups and their files
//
// The groups are derived from the script, never listed by hand: LONG names the
// files that get a group of their own, and every other file of the script is
// in `main`, in script order. So a file added to `test` is run by `main`
// without touching this file, and the union of the groups is the whole script
// by construction (asserted below anyway).
//
// The two LONG suites are themselves split into scenario shards
// (test/tools/segments.js). A group's file sees this process's MD2DOC_SHARD /
// MD2DOC_WORKERS, so CI's ci.yml runs `--group journey` with
// MD2DOC_SHARD=i/N (one shard per job, test/shard-partition.test.js checks the
// matrix covers every shard), and --parallel gives each LONG group
// PARALLEL_WORKERS shards side by side unless MD2DOC_WORKERS says otherwise.
// `main` never sees those variables: none of its files is split this way.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const LONG = { runtime: 'test/editor-client-runtime.test.js', journey: 'test/editor-journey.test.js' };
// Shards per LONG group under --parallel (see the measurements in CLAUDE.md).
const PARALLEL_WORKERS = { runtime: 3, journey: 3 };
const SPLIT_VARS = ['MD2DOC_SHARD', 'MD2DOC_WORKERS', 'MD2DOC_LIST', 'MD2DOC_ONLY', 'MD2DOC_SHARD_CHILD'];

function scriptFiles() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  return String(pkg.scripts.test).split('&&').map((s) => s.trim()).filter(Boolean).map((e) => {
    const m = /^node (test\/[\w.-]+\.test\.js)$/.exec(e);
    if (!m) throw new Error('run-suites: cannot read test script entry ' + JSON.stringify(e));
    return m[1];
  });
}

function groups() {
  const files = scriptFiles();
  const long = Object.values(LONG);
  for (const f of long) if (files.indexOf(f) === -1) throw new Error('run-suites: ' + f + ' is not in the test script');
  const out = { main: files.filter((f) => long.indexOf(f) === -1) };
  for (const k of Object.keys(LONG)) out[k] = [LONG[k]];
  const union = [].concat(...Object.values(out)).sort();
  if (JSON.stringify(union) !== JSON.stringify(files.slice().sort())) throw new Error('run-suites: the groups are not the test script');
  return out;
}

function runFile(file, stdio, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file], { cwd: ROOT, stdio, env });
    child.on('close', (code) => resolve({ code, child }));
  });
}

async function runGroup(name, files) {
  const t0 = Date.now();
  const env = Object.assign({}, process.env);
  if (!LONG[name]) for (const v of SPLIT_VARS) delete env[v];
  for (const f of files) {
    const { code } = await runFile(f, 'inherit', env);
    if (code !== 0) {
      console.error('run-suites: ' + name + ': ' + f + ' exited ' + code);
      return 1;
    }
  }
  console.log('run-suites: group ' + name + ' passed (' + files.length + ' files, ' + Math.round((Date.now() - t0) / 1000) + 's)');
  return 0;
}

// '<group>[ i/N][ xK] + …' → [{ group, shard: {index,total}|null, workers }].
// Throws on anything else, so a typo in ci.yml fails the job and the
// partition test instead of silently running less.
function parseRun(spec, all) {
  const parts = String(spec).split('+').map((p) => p.trim());
  return parts.map((p) => {
    const m = /^([\w-]+)(?:\s+(\d+)\/(\d+))?(?:\s+x(\d+))?$/.exec(p);
    if (!m) throw new Error('run-suites: cannot read run part ' + JSON.stringify(p) + ' (want "<group>[ i/N][ xK]")');
    const part = { group: m[1], shard: m[2] ? { index: Number(m[2]), total: Number(m[3]) } : null, workers: m[4] ? Number(m[4]) : 1 };
    if (all && !all[part.group]) throw new Error('run-suites: no group ' + JSON.stringify(part.group));
    if (!LONG[part.group] && (part.shard || part.workers !== 1)) throw new Error('run-suites: ' + part.group + ' is not split into shards or workers');
    if (part.shard && !(part.shard.index >= 1 && part.shard.index <= part.shard.total)) throw new Error('run-suites: bad shard in ' + JSON.stringify(p));
    return part;
  });
}

// parts: [{ group, shard, workers }]; a part without workers/shard of a LONG
// group gets PARALLEL_WORKERS (unless MD2DOC_WORKERS is set), as --parallel
// always did.
async function runParallel(parts) {
  const t0 = Date.now();
  const kids = parts.map((part) => {
    const name = part.group;
    const env = Object.assign({}, process.env);
    if (part.explicit) {
      delete env.MD2DOC_SHARD; delete env.MD2DOC_WORKERS;
      if (part.shard) env.MD2DOC_SHARD = part.shard.index + '/' + part.shard.total;
      if (part.workers > 1) env.MD2DOC_WORKERS = String(part.workers);
    } else if (LONG[name] && !env.MD2DOC_WORKERS) env.MD2DOC_WORKERS = String(PARALLEL_WORKERS[name]);
    const child = spawn(process.execPath, [__filename, '--group', name], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'], env });
    const kid = { name, text: '', out: 0, live: false, secs: 0 };
    const take = (b) => { kid.text += b.toString('utf8'); if (kid.live) flush(kid, false); };
    child.stdout.on('data', take); child.stderr.on('data', take);
    kid.done = new Promise((resolve) => child.on('close', (code) => { kid.secs = Math.round((Date.now() - t0) / 1000); resolve(code); }));
    return kid;
  });
  function flush(kid, all) {
    const end = all ? kid.text.length : kid.text.lastIndexOf('\n') + 1;
    if (end > kid.out) { process.stdout.write(kid.text.slice(kid.out, end)); kid.out = end; }
  }
  let bad = [];
  for (const kid of kids) {
    kid.live = true; flush(kid, false);
    const code = await kid.done;
    flush(kid, true);
    if (code !== 0) bad.push(kid.name);
  }
  console.log('run-suites: ' + kids.map((k) => k.name + ' ' + k.secs + 's').join(', ') + '; wall ' + Math.round((Date.now() - t0) / 1000) + 's');
  if (bad.length) { console.error('run-suites: failed group(s): ' + bad.join(', ')); return 1; }
  console.log('run-suites: every group passed');
  return 0;
}

if (require.main === module) (async () => {
  const all = groups();
  const args = process.argv.slice(2);
  if (args[0] === '--list') {
    for (const k of Object.keys(all)) console.log(k + ': ' + all[k].join(' '));
    return;
  }
  if (args[0] === '--group') {
    const files = all[args[1]];
    if (!files) { console.error('run-suites: no group ' + JSON.stringify(args[1]) + ' (' + Object.keys(all).join(', ') + ')'); process.exit(2); }
    process.exit(await runGroup(args[1], files));
  }
  if (args[0] === '--parallel') process.exit(await runParallel(Object.keys(all).map((group) => ({ group }))));
  if (args[0] === '--run') {
    const parts = parseRun(args[1], all).map((p) => Object.assign(p, { explicit: true }));
    console.log('run-suites: ' + parts.map((p) => p.group + (p.shard ? ' ' + p.shard.index + '/' + p.shard.total : '') + (p.workers > 1 ? ' x' + p.workers : '')).join(' + '));
    process.exit(await runParallel(parts));
  }
  console.error('usage: run-suites.js --group <' + Object.keys(all).join('|') + '> | --run \'<group>[ i/N][ xK] + …\' | --parallel | --list');
  process.exit(2);
})();

module.exports = { groups, parseRun, LONG, PARALLEL_WORKERS };
