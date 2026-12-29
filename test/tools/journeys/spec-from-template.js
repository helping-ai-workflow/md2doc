#!/usr/bin/env node
'use strict';
// Fill in the --new design-spec template the way a designer does: title,
// purpose, a nested list, two signals, a register, tasks. Compares the changed
// parts of the saved file and checks that the rest is byte for byte as it was.
//   node test/tools/journeys/spec-from-template.js
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { open, runAll, wait } = require('./lib.js');

async function template() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md2doc-new-'));
  const file = path.join(dir, 'spec.md');
  const cli = spawn(process.execPath, [path.join(__dirname, '../../../bin/md2doc.js'), '--new', file, '--no-open'], { stdio: 'ignore' });
  for (let i = 0; i < 100 && !(fs.existsSync(file) && fs.statSync(file).size); i++) await wait(100);
  cli.kill();
  const md = fs.readFileSync(file, 'utf8');
  fs.rmSync(dir, { recursive: true, force: true });
  return md;
}

runAll([['fill in the template', async () => {
  const md = await template();
  const d = await open(md, { ctx: { viewport: { width: 1400, height: 900 } } });
  const over = async (text, words) => { await d.click(text, 1, { clickCount: 3 }); await d.type(words); };
  const cellEnd = async (text) => {
    const b = await d.page.locator('td', { hasText: text }).first().boundingBox();
    await d.press(b.x + b.width - 8, b.y + b.height / 2);
    await d.key('End');
  };
  const row = async (cells) => { for (const c of cells) { await d.key('Tab'); await d.type(c); } };

  await over('模組名稱', 'DMA 控制器設計規格書');
  await over('這個模組做什麼', '負責在 memory 與周邊之間搬資料。');
  await d.key('Enter');
  await d.type('- 支援 4 個 channel');
  await d.key('Enter');
  await d.type('可設 priority');
  await d.key('Enter', 'Tab');
  await d.type('round-robin');
  await d.key('Enter', 'Enter', 'Enter');
  await d.type('詳見第 4 節。');
  await d.click('rst_n');
  await cellEnd('非同步重置');
  await row(['`req`', 'in', '4', '請求', 'ack', 'out', '4', '完成']);
  await cellEnd('啟用');
  await row(['0x04', 'STAT', '[3:0]', 'RO', '0', 'busy']);
  await over('<測試項目>', '搬 1 KB');
  await d.key('Enter');
  await d.type('四個 channel 同時');

  const put = (s, from, to) => { assert.ok(s.includes(from), 'guard: template has ' + from); return s.replace(from, () => to); };
  let want = put(md, '<模組名稱>設計規格書', 'DMA 控制器設計規格書');
  want = put(want, '<這個模組做什麼、為什麼需要它。>', '負責在 memory 與周邊之間搬資料。\n\n- 支援 4 個 channel\n- 可設 priority\n  - round-robin\n\n詳見第 4 節。');
  want = put(want, '低電位有效 |\n', '低電位有效 |\n| `req` | in | 4 | 請求 |\n| ack | out | 4 | 完成 |\n');
  want = put(want, '| 啟用 |\n', '| 啟用 |\n| 0x04 | STAT | \\[3:0\\] | RO | 0 | busy |\n');
  want = put(want, '- [ ] <測試項目>', '- [ ] 搬 1 KB\n- [ ] 四個 channel 同時');
  assert.strictEqual(await d.save(), want);
  const before = await d.blocks();
  await d.reopen();
  assert.deepStrictEqual(await d.blocks(), before, 'reopened');
  assert.deepStrictEqual(d.errors, []);
  await d.close();
}]], 1).then((n) => process.exit(n ? 1 : 0));
