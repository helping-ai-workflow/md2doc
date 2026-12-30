#!/usr/bin/env node
'use strict';
// The check before a release: every journey in this folder, one after the other,
// each to its end whatever the one before it said. Not in npm test and not in CI.
//   npm run test:journeys
//   MD2DOC_ENGINES=webkit npm run test:journeys -- defects
const path = require('path');
const { spawnSync } = require('child_process');

const ALL = ['defects', 'block-actions', 'first-press-after-typing', 'spec-from-template'];
const asked = process.argv.slice(2);
const unknown = asked.filter((n) => !ALL.includes(n));
if (unknown.length) { console.error('no journey ' + unknown.join(', ') + '; there are ' + ALL.join(', ')); process.exit(2); }

const red = [];
for (const name of asked.length ? asked : ALL) {
  console.log('\n== ' + name);
  const t = Date.now();
  const r = spawnSync(process.execPath, [path.join(__dirname, name + '.js')], { stdio: 'inherit', timeout: 15 * 60 * 1000 });
  console.log('== ' + name + ': ' + (r.status === 0 ? 'green' : 'RED (' + (r.signal || r.status) + ')') + ', ' + Math.round((Date.now() - t) / 1000) + ' s');
  if (r.status !== 0) red.push(name);
}
console.log(red.length ? '\nRED: ' + red.join(', ') : '\nall green');
process.exit(red.length ? 1 : 0);
