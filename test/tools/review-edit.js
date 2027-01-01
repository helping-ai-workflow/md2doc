'use strict';
// 處理意見 on the edit page (lib/editor/page/review-panel.js), worked as the author
// works it. Registered by test/editor-click.test.js. Notes: docs/claude/review.md.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const review = require('../../lib/review.js');
const places = require('../../lib/review-place.js');
const { readDocument } = require('../../lib/review-text.js');

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FABJADveWkH6oAAAAAElFTkSuQmCC';
const DOC = ['---', 'version: v1.3', '---', '', '# 傳送器規格', '',
  '把**平行資料**轉成`串列`輸出，鮑率固定為 115200。', '',
  '第二段文字，tx_valid 保持不變。', '',
  '- 第一項', '  - 裡面一項', '',
  '> 引言', '> - 引言裡的項目', '',
  '> [!NOTE]', '> 提示的內文', '',
  '表 1：介面訊號', '',
  '| 訊號 | 說明 |', '|---|---|', '| `clk` | 系統時脈 |', '| `rst_n` | 同步重置，低電位有效 |', '',
  '文字旁的 ![小圖](assets/a.png) 圖片。', '',
  '```wavedrom', '{ signal: [{ name: "clk", wave: "p..." }] }', '```', '',
  '圖 1：交握時序', '',
  '最後一段。', ''].join('\n');
const ASSETS = { 'assets/a.png': PNG };

module.exports = function (check, h) {
  const { quiet, until, wait, DESKTOP, PHONE } = h;
  const jsonOf = (boot) => path.join(path.dirname(boot.mdPath), 'doc.comments.json');
  const disk = (boot) => JSON.parse(fs.readFileSync(jsonOf(boot), 'utf8'));
  const md = (boot) => fs.readFileSync(boot.mdPath, 'utf8');
  // A comment on the n-th `quote` of `text`, as the review copy writes one.
  function on(text, quote, o = {}) {
    const key = quote.replace(/\s+/g, '');
    let i = -1;
    const t = readDocument(text).text;
    for (let k = 0; k <= (o.nth || 0); k++) i = t.indexOf(key, i + 1);
    assert.ok(i >= 0, quote);
    return Object.assign({ id: 'c-' + i, review: 'r-1', by: 'p-1', author: '審閱者甲', date: '2027-01-02T00:00:00.000Z',
      quote: key === places.OBJ ? '圖' : quote, text: '意見', status: 'open', place: places.placeAt(t, i, key.length) }, o.c);
  }
  const copyOf = (comments, o) => '<!DOCTYPE html><script>window.ran = 1</script><script type="application/json" id="md2doc-review-data">' +
    review.scriptJson(Object.assign({ version: 1, name: 'doc', review: { id: 'r-1', label: 'v1.3' }, comments }, o)) + '</script>';
  const storeOf = (text, comments) => review.stringify({ version: 1, reviews: [{ id: 'r-1', label: 'v1.3', date: '2027-01-02T00:00:00.000Z', source: text }], comments });
  // The file beside the document before the page is opened.
  const beside = (text, comments) => async (page, boot) => { fs.writeFileSync(jsonOf(boot), storeOf(text, comments)); };
  const files = (...list) => list.map(([name, html]) => ({ name, mimeType: 'text/html', buffer: Buffer.from(html) }));
  const take = async (page, ...list) => { await page.setInputFiles('[data-review-import]', files(...list)); await quiet(page); await wait(100); };
  const said = (page) => page.evaluate(() => { const e = document.querySelector('.ed-conflict'); return e ? [e.getAttribute('data-level'), e.querySelector('.ed-msg-text').textContent] : null; });
  const head = (page) => page.locator('.rv-head b').innerText();
  const cards = (page) => page.locator('.rv-panel .rv-card').evaluateAll((l) => l.map((c) => c.innerText.replace(/\s*\n+\s*/g, ' | ')));
  const marked = (page) => page.evaluate(() => ['rv-mark', 'rv-on'].map((n) => [...(CSS.highlights.get(n) || [])].map((r) => r.toString().replace(/\s+/g, ' ')).sort()));
  const press = async (page, quote, act) => { await page.locator('.rv-panel .rv-card', { hasText: quote }).locator('[data-act=' + act + ']').click(); await quiet(page); await wait(400); };
  const save = async (page) => { await page.keyboard.press('Control+s'); await quiet(page); await wait(100); await quiet(page); };
  const menu = async (page, row) => { await page.locator('[data-ed-tb="review"]').click(); await page.locator('.ed-toolbar-menu [data-review="' + row + '"]').click(); };
  const exportCopy = async (page) => { await menu(page, 'export'); await until(() => said(page), (v) => v && /匯出/.test(v[1]), 30000); };
  // ✕ waits for what leaving the text has to draw; no hand is faster, a test is
  const inText = (page) => until(() => page.evaluate(() => document.activeElement.isContentEditable), (v) => v, 2000);
  const opened = (page) => page.waitForSelector('.rv-panel .rv-card');

  check('review: the whole way, two colleagues, one edited document, and a second round', DESKTOP, async (page, boot) => {
    const dir = path.dirname(boot.mdPath);
    const was = md(boot);
    await exportCopy(page);
    assert.deepStrictEqual(await said(page), ['notice', '已匯出 doc（審閱版）.html']);
    assert.strictEqual(md(boot), was);
    const url = (f) => 'file://' + encodeURI(path.join(dir, f));
    // one colleague after the other, in the file the one before saved
    const write = async (from, to, name, list) => {
      const p = await page.context().newPage();
      await p.goto(url(from));
      await p.waitForSelector('.rv-bar');
      await p.evaluate(() => localStorage.clear());
      await p.reload();
      for (const [text, words, suggest] of list) {
        await p.evaluate((want) => {
          const ui = window.md2docReviewUi;
          const t = ui.readPage(document.getElementById('md2doc-content'));
          const r = ui.rangeOf(t, t.text.indexOf(want), want.length);
          r.startContainer.parentElement.scrollIntoView({ block: 'center' });
          getSelection().removeAllRanges();
          getSelection().addRange(r);
        }, text);
        await p.click('.rv-float');
        await p.fill('.rv-form [name=name]', name);
        await p.fill('.rv-form [name=text]', words);
        if (suggest) await p.fill('.rv-form [name=suggest]', suggest);
        await p.click('.rv-form [data-act=add]');
      }
      const [d] = await Promise.all([p.waitForEvent('download'), p.click('.rv-bar [data-act=save]')]);
      await d.saveAs(path.join(dir, to));
      await p.close();
    };
    await write('doc（審閱版）.html', 'a.html', '審閱者甲', [['同步重置', '幾個週期？', '同步重置至少維持 2 個週期'], ['固定為115200', '可以改嗎？', '由 baud_div 設定']]);
    await write('a.html', 'b.html', '審閱者乙', [['第二段文字', '太短了'], ['引言裡的項目', '', '引言裡的第一項']]);
    // meanwhile the author goes on writing
    await page.locator('.content p', { hasText: '第二段文字' }).click({ position: { x: 3, y: 10 } });
    await page.keyboard.press('Home');
    await page.keyboard.type('改寫過的');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Delete');
    await save(page);
    await page.setInputFiles('[data-review-import]', [path.join(dir, 'b.html'), path.join(dir, 'a.html')]);
    await quiet(page);
    await until(() => said(page), (v) => v && /匯入/.test(v[1]));
    assert.deepStrictEqual(await said(page), ['notice', '已匯入 4 則意見。']);
    assert.strictEqual(await head(page), '待處理 4 則');
    assert.deepStrictEqual(await cards(page), [
      '審閱者甲 | 固定為 115200 | 可以改嗎？ | 建議改成：由 baud_div 設定 | 套用標示完成回覆',
      '審閱者乙 | 引言裡的項目 | 建議改成：引言裡的第一項 | 套用標示完成回覆',
      '審閱者甲 | 同步重置 | 幾個週期？ | 建議改成：同步重置至少維持 2 個週期 | 套用標示完成回覆',
      '審閱者乙 | 第二段文字 | 原文已修改 | 太短了 | 標示完成回覆',
    ].map((s) => s.replace(/套用標示完成回覆/, '套用 | 標示完成 | 回覆').replace(/ 標示完成回覆/, ' 標示完成 | 回覆')));
    const edited = md(boot);
    await press(page, '同步重置', 'apply');
    assert.deepStrictEqual(await said(page), ['notice', '已套用建議，按「復原」可以取消。']);
    assert.strictEqual(await page.locator('.content td', { hasText: '至少維持' }).innerText(), '同步重置至少維持 2 個週期，低電位有效');
    await press(page, '固定為', 'apply');
    assert.strictEqual(await head(page), '待處理 2 則');
    assert.strictEqual(md(boot), edited, 'nothing is saved by it');
    await page.locator('[data-ed-tb="undo"]').click();
    await quiet(page);
    await until(() => head(page), (v) => v === '待處理 3 則');
    assert.ok(/固定為 115200/.test(await page.locator('.content').innerText()), 'one step takes one suggestion back');
    await press(page, '第二段文字', 'reply');
    await page.keyboard.type('已經重寫');
    await page.locator('.rv-panel [data-act=send]').click();
    await quiet(page);
    await press(page, '第二段文字', 'done');
    await save(page);
    assert.strictEqual(md(boot), edited.replace('同步重置', '同步重置至少維持 2 個週期'));
    assert.deepStrictEqual(disk(boot).comments.map((c) => [c.quote, c.status, c.applied]),
      [['同步重置', 'done', true], ['固定為 115200', 'open', undefined], ['第二段文字', 'done', undefined], ['引言裡的項目', 'open', undefined]]);
    await page.reload();
    await opened(page);
    assert.strictEqual(await head(page), '待處理 2 則');
    await exportCopy(page);
    const p = await page.context().newPage();
    await p.goto(url('doc（審閱版）.html'));
    await p.waitForSelector('.rv-card');
    const again = await p.locator('.rv-card').evaluateAll((l) => l.map((c) => c.innerText.replace(/\s*\n+\s*/g, ' | ')));
    assert.strictEqual(again.length, 4);
    assert.ok(again.some((c) => /^審閱者乙 已完成 \| 第二段文字 \| 太短了 \| 作者：已經重寫( \| 編輯 \| 刪除)?$/.test(c)), again.join('\n'));
    assert.ok(again.slice(0, 2).every((c) => !/已完成/.test(c)) && again.slice(2).every((c) => /已完成/.test(c)));
    await p.close();
  }, { md: DOC, assets: ASSETS });

  const EVERY = [['傳送器規格'], ['平行資料轉成串列輸出'], ['裡面一項'], ['引言裡的項目'], ['提示的內文'], ['表1：介面訊號'], ['系統時脈'], ['交握時序']];
  check('review: every kind of text is marked where it stands, and 套用 writes only that', DESKTOP, async (page, boot) => {
    await opened(page);
    assert.deepStrictEqual((await marked(page))[0].map((t) => t.replace(/\s/g, '')).filter((t) => !/最後一段/.test(t)).sort(), EVERY.map((e) => e[0]).sort());
    assert.strictEqual(await page.locator('.rv-layer > div').count(), 2, 'the two pictures are outlined');
    let want = DOC;
    for (const [quote] of EVERY) {
      await press(page, quote, 'apply');
      if (quote === '平行資料轉成串列輸出') { want = want.replace('**平行資料**', '**並列資料**'); continue; } // the rest keeps its look
      const src = quote.replace('表1', '表 1');
      want = want.replace(src, src + '新');
    }
    await save(page);
    assert.strictEqual(md(boot), want);
    assert.strictEqual(await head(page), '待處理 3 則');
    // where nothing can be written safely the words are there to copy
    assert.strictEqual(await page.locator('.rv-card', { hasText: '最後一段' }).locator('[data-act=apply]').count(), 0);
    assert.strictEqual(await page.locator('.rv-card', { hasText: '最後一段' }).locator('[data-act=copy]').count(), 1);
  }, { md: DOC, assets: ASSETS, limit: 120000, before: beside(DOC, EVERY.map(([q]) => on(DOC, q, { c: { suggest: q === '平行資料轉成串列輸出' ? '並列資料轉成串列輸出' : q.replace('表1', '表 1') + '新' } }))
    .concat(on(DOC, places.OBJ), on(DOC, places.OBJ, { nth: 1 }), on(DOC, places.OBJ + '圖1：交握時序最後一段', { c: { suggest: '兩段合成一段' } }))) });

  check('review: a paragraph whose picture is commented is written as it was', DESKTOP, async (page, boot) => {
    await opened(page);
    assert.strictEqual(await page.locator('.rv-layer > div').count(), 1);
    await page.locator('.content p', { hasText: '文字旁的' }).click({ position: { x: 4, y: 12 } });
    await page.keyboard.press('Home');
    await page.keyboard.type('在');
    await save(page);
    assert.strictEqual(md(boot), DOC.replace('文字旁的', '在文字旁的'));
    await page.locator('.content p img').click();
    await quiet(page);
    assert.strictEqual(await page.locator('.rv-card.rv-sel').count(), 1, 'a press on the picture chooses its card');
  }, { md: DOC, assets: ASSETS, before: beside(DOC, [on(DOC, places.OBJ)]) });

  check('review: a press on a mark chooses its card, a press on a card goes to its mark; the caret is where it was pressed', DESKTOP, async (page) => {
    await opened(page);
    const mid = (n) => page.evaluate((k) => { const r = [...CSS.highlights.get('rv-mark')][k].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, n);
    await page.mouse.click(...await mid(0));
    await wait(150);
    assert.ok(/第二段/.test(await page.locator('.rv-card.rv-sel').innerText()));
    assert.deepStrictEqual(await marked(page), [['最後一段'], ['第二段文字']]);
    await page.keyboard.type('X');
    assert.ok(/第二X段文字|第二段X文字|第二段文X字|第X二段文字/.test(await page.locator('.content').innerText()), 'the text takes the typing');
    await page.keyboard.press('Control+z');
    await quiet(page);
    await page.locator('.rv-card', { hasText: '最後一段' }).click({ position: { x: 100, y: 12 } });
    await until(() => page.evaluate(() => { const r = [...CSS.highlights.get('rv-on')][0].getBoundingClientRect(); return r.top > 50 && r.bottom < innerHeight; }), (v) => v);
    assert.deepStrictEqual((await marked(page))[1], ['最後一段']);
  }, { md: DOC.replace('\n最後一段', '\n' + '補充的一段。\n\n'.repeat(40) + '最後一段'), before: (page, boot) => beside(md(boot), [on(md(boot), '第二段文字'), on(md(boot), '最後一段')])(page, boot) });

  check('review: marks follow the writing; a comment whose words are gone says so and comes back with them', DESKTOP, async (page) => {
    await opened(page);
    await page.locator('.content p', { hasText: '第二段文字' }).click({ position: { x: 3, y: 10 } });
    await page.keyboard.press('Home');
    await page.keyboard.type('在前面加字，');
    await wait(500);
    assert.deepStrictEqual(await marked(page), [[], ['第二段文字']], 'still being typed');
    await page.locator('.content p', { hasText: '最後一段' }).click();
    await quiet(page); await wait(500); await quiet(page);
    assert.deepStrictEqual(await marked(page), [['第二段文字'], []], 'written');
    await page.locator('.content p', { hasText: '第二段文字' }).click({ clickCount: 3 });
    await page.keyboard.type('整段換掉');
    await page.locator('.content p', { hasText: '最後一段' }).click();
    await until(() => page.locator('.rv-gone').count(), (v) => v === 1);
    assert.deepStrictEqual(await marked(page), [[], []]);
    await page.locator('[data-ed-tb="undo"]').click();
    await until(() => page.locator('.rv-gone').count(), (v) => v === 0);
    assert.deepStrictEqual((await marked(page))[0], ['第二段文字']);
  }, { md: DOC, before: beside(DOC, [on(DOC, '第二段文字')]) });

  check('review: what is being typed when 套用 is pressed is written too, as its own step', DESKTOP, async (page) => {
    await opened(page);
    await page.locator('.content p', { hasText: '第二段文字' }).click({ position: { x: 3, y: 10 } });
    await page.keyboard.press('End');
    await page.keyboard.type('加上這句');
    await press(page, '第二段文字', 'apply');
    const text = () => page.locator('.content p', { hasText: 'tx_valid' }).innerText();
    assert.strictEqual(await text(), '第二段說明，tx_valid 保持不變。加上這句');
    await page.keyboard.press('Control+z');
    await quiet(page);
    assert.strictEqual(await text(), '第二段文字，tx_valid 保持不變。加上這句');
    await page.keyboard.press('Control+y');
    await quiet(page);
    await until(() => head(page), (v) => v === '待處理 0 則');
  }, { md: DOC, before: beside(DOC, [on(DOC, '第二段文字', { c: { suggest: '第二段說明' } })]) });

  check('review: 標示完成, 重新開啟 and replies are kept at once; an applied one only once the document is saved', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '系統時脈', 'done');
    assert.deepStrictEqual(disk(boot).comments.map((c) => c.status), ['open', 'done']);
    assert.ok(/^審閱者甲 已完成/.test((await cards(page))[1]), 'below');
    await press(page, '系統時脈', 'open');
    assert.deepStrictEqual(disk(boot).comments.map((c) => c.status), ['open', 'open']);
    await press(page, '第二段文字', 'apply');
    assert.strictEqual(disk(boot).comments[0].status, 'open');
    await save(page);
    assert.deepStrictEqual([disk(boot).comments[0].status, disk(boot).comments[0].applied], ['done', true]);
    await page.keyboard.press('Control+z');
    await until(() => head(page), (v) => v === '待處理 2 則');
    assert.strictEqual(await head(page), '待處理 2 則');
    await save(page);
    assert.strictEqual(disk(boot).comments[0].status, 'open', 'taken back and saved');
    assert.strictEqual(md(boot), DOC);
  }, { md: DOC, before: beside(DOC, [on(DOC, '第二段文字', { c: { suggest: '第二段說明' } }), on(DOC, '系統時脈')]) });

  check('review: a reply by keyboard; its keys are its own, Ctrl+S still saves, and words in it are not lost', DESKTOP, async (page, boot) => {
    await opened(page);
    await page.locator('.rv-card').first().focus();
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.locator('.rv-card.rv-sel').count(), 1);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('- /好的 <b>**粗**</b>');
    await page.keyboard.press('Control+z');
    assert.strictEqual(md(boot), DOC);
    await page.locator('.rv-panel textarea').fill('兩行\n<img src=x onerror=alert(1)>');
    await save(page);
    assert.strictEqual(await page.locator('.rv-panel textarea').inputValue(), '兩行\n<img src=x onerror=alert(1)>');
    await page.locator('.rv-card', { hasText: '系統時脈' }).locator('[data-act=reply]').click();
    assert.strictEqual(await page.locator('.rv-panel textarea').count(), 1);
    assert.ok(/請先送出或取消/.test((await said(page))[1]));
    await page.keyboard.press('Control+Enter');
    await until(() => page.locator('.rv-reply').count(), (v) => v === 1);
    assert.strictEqual(await page.locator('.rv-reply').innerText(), '您：兩行\n<img src=x onerror=alert(1)>');
    assert.strictEqual(disk(boot).comments[0].replies[0].text, '兩行\n<img src=x onerror=alert(1)>');
    assert.strictEqual(md(boot), DOC);
  }, { md: DOC, before: beside(DOC, [on(DOC, '第二段文字'), on(DOC, '系統時脈')]) });

  check('review: what comes back is data: names and words with markup, 100,000 characters, files that are something else', DESKTOP, async (page, boot) => {
    const bad = '</script><script>window.hit = 1</script>"\'<img src=x onerror="window.hit=1">';
    const list = [on(DOC, '第二段文字', { c: { author: bad, text: bad, suggest: bad } }), on(DOC, '系統時脈', { c: { id: 'c-long', text: '長'.repeat(100000), author: '名'.repeat(100000) } })];
    await take(page, ['a.html', copyOf(list)]);
    await opened(page);
    assert.strictEqual(await page.locator('.rv-card b').first().innerText(), bad.slice(0, 100));
    assert.ok((await page.locator('.rv-card').first().innerText()).includes('建議改成：' + bad));
    const size = await page.locator('.rv-panel').evaluate((e) => [e.scrollWidth <= e.clientWidth, e.scrollHeight < 2500]);
    assert.deepStrictEqual(size, [true, true]);
    await press(page, '第二段文字', 'apply');
    await save(page);
    assert.deepStrictEqual(await page.evaluate(() => [window.hit, window.ran]), [undefined, undefined], 'nothing of it ran');
    assert.ok(readDocument(md(boot)).text.includes(bad.replace(/\s/g, '')), 'in the document it is the words, not markup');
    const kept = fs.readFileSync(jsonOf(boot), 'utf8');
    await take(page, ['a.html', copyOf(list)]);
    assert.deepStrictEqual(await said(page), ['notice', '沒有新的意見，這份之前已經匯入過了。']);
    await take(page, ['x.html', '<html></html>'], ['y.html', copyOf([], { name: 'other', review: { id: 'r-9', label: '' } })], ['z.html', copyOf([on(DOC, '最後一段')])]);
    assert.deepStrictEqual(await said(page), ['error', '已匯入 1 則意見。「x.html」不是 md2doc 的審閱版。「y.html」是另一份文件的審閱版，沒有匯入。']);
    assert.strictEqual(disk(boot).comments.length, 3);
    assert.notStrictEqual(fs.readFileSync(jsonOf(boot), 'utf8'), kept);
  }, { md: DOC });

  const repo = path.join(__dirname, '..', '..');
  for (const [name, text] of [['every kind', DOC], ...['docs/readme/demo.md', 'test/fixtures/roundtrip-lists.md'].map((f) => [f, fs.readFileSync(path.join(repo, f), 'utf8')])]) {
    check('review: the edit page reads the same text as the source: ' + name, DESKTOP, async (page) => {
      const want = readDocument(text).text;
      const shown = () => page.evaluate(() => window.md2docReviewUi.readPage(document.querySelector('.content')).text);
      assert.strictEqual(await until(shown, (v) => v === want), want);
    }, { md: text, assets: ASSETS });
  }

  const TITLED = DOC.replace('version: v1.3', 'title: 傳送器規格\nversion: v1.3');
  check('review: a comment on 文件資訊 is marked, with a title shown there that the reader page has only once', DESKTOP, async (page) => {
    await opened(page);
    await until(() => marked(page), (v) => v[0].length === 1);
    assert.deepStrictEqual(await marked(page), [['v1.3'], []]);
  }, { md: TITLED, before: beside(TITLED, [on(TITLED, 'v1.3')]) });

  check('review: what was sent is offered by 比較版本, and the comparison covers the cards', DESKTOP, async (page, boot) => {
    await opened(page);
    await exportCopy(page);
    assert.strictEqual(disk(boot).reviews.length, 1);
    await menu(page, 'compare');
    await page.waitForSelector('.ed-compare iframe');
    const frame = page.frameLocator('.ed-compare iframe');
    await until(() => frame.locator('body').innerText(), (v) => /v1\.3/.test(v));
    assert.match(await frame.locator('body').innerText(), /v1\.3/);
    const top = await page.evaluate(() => { const r = document.querySelector('.rv-panel').getBoundingClientRect(); return !!document.elementFromPoint(r.left + 40, r.top + 60).closest('.ed-compare'); });
    assert.strictEqual(top, true);
    await page.screenshot({ path: path.join(path.dirname(boot.mdPath), 'compare.png') });
    if (process.env.MD2DOC_SHOT) fs.copyFileSync(path.join(path.dirname(boot.mdPath), 'compare.png'), process.env.MD2DOC_SHOT);
  }, { md: DOC, before: beside(DOC, [on(DOC, '系統時脈')]) });

  check('review: 匯出審閱版 with unsaved changes sends what is on the screen, and says so', DESKTOP, async (page, boot) => {
    const dir = path.dirname(boot.mdPath);
    await page.locator('.content p', { hasText: '最後一段' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('還沒存檔的字'); // still being typed when it is sent
    await exportCopy(page);
    assert.deepStrictEqual(await said(page), ['notice', '已匯出 doc（審閱版）.html（含尚未儲存的修改）']);
    const now = DOC.replace('最後一段。', '最後一段。還沒存檔的字');
    assert.strictEqual(disk(boot).reviews[0].source, now);
    assert.strictEqual(md(boot), DOC, 'the .md waits for a save');
    const p = await page.context().newPage();
    await p.goto('file://' + encodeURI(path.join(dir, 'doc（審閱版）.html')));
    await p.waitForSelector('.rv-bar');
    const body = (t) => t.slice(t.indexOf('把平行')); // the reader page puts 文件資訊 under the title
    assert.strictEqual(body(await p.evaluate(() => window.md2docReviewUi.readPage(document.getElementById('md2doc-content')).text)), body(readDocument(now).text));
    await p.close();
    await save(page);
    await until(() => md(boot), (v) => v === now);
    assert.strictEqual(md(boot), disk(boot).reviews[0].source, 'saved, the three are the same');
  }, { md: DOC });

  check('review: a file of comments changed from elsewhere is added to, never written over', DESKTOP, async (page, boot) => {
    await opened(page);
    const put = (f) => { const s = disk(boot); f(s); fs.writeFileSync(jsonOf(boot), JSON.stringify(s)); };
    const statuses = () => disk(boot).comments.map((c) => c.author + ' ' + c.status + ' ' + (c.replies || []).map((r) => r.text).join());
    // a colleague's file: one more comment, one more review, a reply
    put((s) => { s.comments.push(on(DOC, '裡面一項', { c: { id: 'c-pulled', author: '審閱者乙' } })); s.reviews.push({ id: 'r-2', label: 'v1.4', source: 'x' }); s.comments[0].replies = [{ id: 'a-1', from: 'author', text: '別處寫的' }]; });
    await press(page, '系統時脈', 'done');
    await until(statuses, (v) => / done /.test(v[0]));
    assert.deepStrictEqual(statuses(), ['審閱者甲 done 別處寫的', '審閱者甲 open ', '審閱者乙 open ']);
    assert.strictEqual(disk(boot).reviews.length, 2);
    assert.ok((await cards(page)).some((c) => /審閱者乙/.test(c)), 'and it is shown');
    // applied here, and changed elsewhere before the save
    await press(page, '第二段文字', 'apply');
    put((s) => { s.comments.push(on(DOC, '引言裡的項目', { c: { id: 'c-pulled-2', author: '審閱者丙' } })); });
    await save(page);
    await until(statuses, (v) => / done /.test(v[1]));
    assert.deepStrictEqual(statuses().map((v) => v.split(' ').slice(0, 2).join(' ')), ['審閱者甲 done', '審閱者甲 done', '審閱者乙 open', '審閱者丙 open']);
    // one that is no longer there, with a reply half written: told, and the words stay
    await page.locator('.rv-card', { hasText: '裡面一項' }).locator('[data-act=reply]').click();
    await page.keyboard.type('寫到一半');
    put((s) => { s.comments = s.comments.filter((c) => c.id !== 'c-pulled'); });
    const before = fs.readFileSync(jsonOf(boot), 'utf8');
    await page.locator('.rv-card [data-act=send]').click();
    await until(() => said(page), (v) => v && v[0] === 'error');
    assert.deepStrictEqual(await said(page), ['error', '這則意見已經不在意見檔「doc.comments.json」裡，沒有更新。']);
    await wait(200);
    assert.strictEqual(await page.locator('.rv-card textarea').inputValue(), '寫到一半');
    assert.strictEqual(fs.readFileSync(jsonOf(boot), 'utf8'), before);
    // and one a merge left broken is not touched
    fs.writeFileSync(jsonOf(boot), '<<<<<<< HEAD\n' + before);
    await press(page, '引言裡的項目', 'done');
    assert.match((await said(page))[1], /內容損壞/);
    assert.strictEqual(fs.readFileSync(jsonOf(boot), 'utf8'), '<<<<<<< HEAD\n' + before);
  }, { md: DOC, before: beside(DOC, [on(DOC, '系統時脈'), on(DOC, '第二段文字', { c: { suggest: '第二段的文字' } })]) });

  const THREE = [on(DOC, '第二段文字', { c: { suggest: '第二段說明' } }), on(DOC, '系統時脈', { c: { suggest: '主時脈' } }), on(DOC, '最後一段', { c: { suggest: '末段' } })];
  check('review: a double press and a key held down act once, and never on the next comment', DESKTOP, async (page, boot) => {
    await opened(page);
    const acts = [];
    page.on('request', (r) => { if (/\/api\/review$/.test(r.url())) { const b = r.postDataJSON(); if (b.do === 'act' || b.do === 'plan') acts.push(b.do); } });
    const button = (quote, act) => page.locator('.rv-card', { hasText: quote }).locator('[data-act=' + act + ']');
    // three presses, the later ones when the cards have moved
    const hammer = async (b) => { const r = await b.boundingBox(); for (let i = 0; i < 4; i++) { await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); await wait(200); } await quiet(page); };
    await hammer(button('第二段文字', 'apply'));
    await until(() => head(page), (v) => v === '待處理 2 則');
    assert.deepStrictEqual([await head(page), acts], ['待處理 2 則', ['plan']]);
    await hammer(button('系統時脈', 'done'));
    assert.deepStrictEqual([await head(page), acts], ['待處理 1 則', ['plan', 'act']]);
    await button('最後一段', 'reply').click();
    await page.keyboard.type('好');
    for (let i = 0; i < 4; i++) { await page.keyboard.down('Control'); await page.keyboard.down('Enter'); }
    await page.keyboard.up('Enter'); await page.keyboard.up('Control');
    await until(() => disk(boot).comments[2].replies, (v) => !!v);
    await button('最後一段', 'reply').click();
    await page.keyboard.type('再回');
    await button('最後一段', 'send').dblclick();
    await wait(300);
    assert.deepStrictEqual(disk(boot).comments[2].replies.map((r) => r.text), ['好', '再回']);
    await button('最後一段', 'done').focus();
    for (let i = 0; i < 5; i++) { await page.keyboard.down('Enter'); await wait(60); }
    await page.keyboard.up('Enter');
    await until(() => head(page), (v) => v === '待處理 0 則');
    assert.deepStrictEqual(disk(boot).comments.map((c) => c.status), ['open', 'done', 'done'], 'the applied one waits for a save');
    assert.strictEqual(md(boot), DOC);
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review: the server failing or gone: told once, the card closes, what was written stays', DESKTOP, async (page, boot) => {
    await opened(page);
    let n = 0;
    let how = '500';
    await page.route('**/api/review', (r) => { n++; return how === '500' ? r.fulfill({ status: 500, body: 'oops' }) : r.abort(); });
    const was = fs.readFileSync(jsonOf(boot), 'utf8');
    await page.locator('.rv-card', { hasText: '最後一段' }).locator('[data-act=reply]').click();
    await page.keyboard.type('寫到一半');
    for (how of ['500', 'gone']) {
      for (const act of ['send', 'done', 'apply']) {
        n = 0;
        const card = page.locator('.rv-card', { hasText: act === 'send' ? '最後一段' : '第二段文字' });
        await wait(550);
        await card.locator('[data-act=' + act + ']').click();
        await until(() => said(page), (v) => !!v);
        await wait(1200);
        assert.deepStrictEqual([await said(page), n], [['error', '編輯伺服器沒有回應，意見沒有更新。'], 1], how + ' ' + act);
        await page.locator('.ed-conflict button').last().click();
        await wait(300);
        assert.deepStrictEqual([await said(page), n], [null, 1], 'closed, and not back');
        assert.strictEqual(await page.locator('.rv-card textarea').inputValue(), '寫到一半');
      }
    }
    // an edit asks once for the places, in silence
    n = 0;
    await page.locator('.content p', { hasText: '最後一段' }).click();
    await page.keyboard.press('End');
    await page.keyboard.type('加字');
    await wait(1500);
    assert.ok(n <= 3, 'asked ' + n + ' times');
    assert.strictEqual(await said(page), null);
    assert.strictEqual(fs.readFileSync(jsonOf(boot), 'utf8'), was);
    await page.unroute('**/api/review');
    await page.locator('.rv-card [data-act=send]').click();
    await until(() => disk(boot).comments[2].replies, (v) => !!v);
    assert.strictEqual(disk(boot).comments[2].replies[0].text, '寫到一半');
  }, { md: DOC, before: beside(DOC, THREE) });

  for (const [name, times] of [['split view', 1], ['source alone', 2]]) {
    check('review: taken in from the ' + name + ': what was being typed is there, and the caret', DESKTOP, async (page, boot) => {
      for (let i = 0; i < times; i++) { await page.locator('[data-ed-tb="view-mode"]').click(); await quiet(page); await wait(200); }
      await page.keyboard.press('Control+End');
      await page.keyboard.type('\n新的一段');
      await take(page, ['a.html', copyOf([on(DOC, '系統時脈')])]);
      await opened(page);
      assert.strictEqual(await page.locator('.rv-panel').isVisible(), true);
      assert.strictEqual(await page.evaluate(() => document.activeElement.textContent), '新的一段');
      await page.keyboard.press('End');
      await page.keyboard.type('，接著');
      await page.locator('.rv-card').click({ position: { x: 20, y: 12 } });
      await press(page, '系統時脈', 'done');
      await page.locator('.rv-head [data-act=close]').click(); // back in the paragraph, though a card was pressed
      await page.keyboard.type('打字');
      // by keyboard: from the text to the panel, ✕, and back in the text
      await menu(page, 'open');
      await until(() => page.locator('.rv-panel').isVisible(), (v) => v);
      await page.locator('.rv-head [data-act=close]').focus();
      await page.keyboard.press('Enter');
      await inText(page);
      await page.keyboard.press('End');
      await page.keyboard.type('。');
      await save(page);
      assert.strictEqual(md(boot), DOC + '\n新的一段，接著打字。');
    }, { md: DOC });
  }

  const undo = async (page, to) => { await page.keyboard.press('Control+z'); assert.strictEqual(await until(() => head(page), (v) => v === to), to); await quiet(page); await wait(400); };
  const states = (boot) => disk(boot).comments.map((c) => c.status);
  const buttons = (page, quote) => page.locator('.rv-panel .rv-card', { hasText: quote }).locator('button').allInnerTexts();

  check('review again: applied, taken back, then 標示完成: done, and it stays so in the file', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '第二段文字', 'apply');
    await undo(page, '待處理 3 則');
    await press(page, '第二段文字', 'done');
    assert.strictEqual(await head(page), '待處理 2 則');
    await save(page);
    await press(page, '系統時脈', 'apply');
    await save(page);
    assert.deepStrictEqual(states(boot), ['done', 'done', 'open']);
    await press(page, '第二段文字', 'open');
    assert.deepStrictEqual([states(boot)[0], await head(page)], ['open', '待處理 2 則']);
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review again: a colleague changes an applied comment: it is open again, and no save closes it', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '第二段文字', 'apply');
    await save(page);
    assert.deepStrictEqual(states(boot), ['done', 'open', 'open']);
    // the page's own undo and redo go on working after a save
    await undo(page, '待處理 3 則');
    await page.keyboard.press('Control+y');
    await until(() => head(page), (v) => v === '待處理 2 則');
    await save(page);
    assert.deepStrictEqual(states(boot), ['done', 'open', 'open']);
    await take(page, ['a.html', copyOf([on(DOC, '第二段文字', { c: { suggest: '第二段說明', text: '還是不夠清楚', edited: '2027-01-05T00:00:00.000Z' } })])]);
    assert.deepStrictEqual(await said(page), ['notice', '已匯入 0 則意見，更新 1 則。']);
    assert.strictEqual(await head(page), '待處理 3 則');
    await page.locator('.content p', { hasText: '最後一段' }).click();
    await page.keyboard.type('x');
    await save(page);
    await wait(300);
    assert.deepStrictEqual(states(boot), ['open', 'open', 'open']);
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review again: back from another window, the first press on a button counts', DESKTOP, async (page, boot) => {
    await opened(page);
    const at = async (act) => { const r = await page.locator('.rv-card', { hasText: '系統時脈' }).locator('[data-act=' + act + ']').boundingBox(); await page.mouse.move(r.x + r.width / 2, r.y + r.height / 2); };
    // the same answer draws nothing anew
    await page.evaluate(() => { window.was = document.querySelector('.rv-card'); window.dispatchEvent(new Event('focus')); });
    await wait(400);
    assert.strictEqual(await page.evaluate(() => window.was.isConnected), true);
    // another one waits for the press that is under way
    await at('done');
    const store = disk(boot);
    store.comments[0].text = '別的視窗改了';
    fs.writeFileSync(jsonOf(boot), review.stringify(store));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.mouse.down();
    await wait(500);
    await page.mouse.up();
    await until(() => head(page), (v) => v === '待處理 2 則');
    assert.deepStrictEqual([await head(page), states(boot)[1]], ['待處理 2 則', 'done']);
    assert.ok((await cards(page))[0].includes('別的視窗改了'));
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review again: a reply half written outlives the page loading itself anew, and leaving warns', DESKTOP, async (page, boot) => {
    await opened(page);
    await page.locator('.rv-card', { hasText: '系統時脈' }).locator('[data-act=reply]').click();
    await page.keyboard.type('寫到一半');
    const asks = [];
    page.on('dialog', (d) => { asks.push(d.type()); d.dismiss().catch(() => {}); });
    await page.evaluate(() => { window.first = true; setTimeout(() => location.reload(), 0); });
    await until(() => asks, (v) => v.length > 0);
    assert.deepStrictEqual([asks, await page.evaluate(() => window.first)], [['beforeunload'], true]);
    fs.writeFileSync(boot.mdPath, DOC + '\n別處加的一段。\n');
    const box = page.locator('.rv-card textarea');
    await until(() => page.evaluate(() => !window.first && !!document.querySelector('.rv-card textarea')).catch(() => false), (v) => v, 15000);
    assert.strictEqual(await box.inputValue(), '寫到一半');
    assert.ok((await page.locator('.content').innerText()).includes('別處加的一段'));
    assert.strictEqual(asks.length, 1, 'the page asks nobody when it does it itself');
    await page.locator('.rv-card [data-act=send]').click();
    await until(() => disk(boot).comments[1].replies, (v) => !!v);
    assert.strictEqual(disk(boot).comments[1].replies[0].text, '寫到一半');
  }, { md: DOC, before: beside(DOC, THREE) });

  for (const reload of [false, true]) {
    check('review again: a reply given up to a comment that is gone meanwhile: the card goes too' + (reload ? ', after a reload' : ''), DESKTOP, async (page, boot) => {
      await opened(page);
      await page.locator('.rv-card', { hasText: '系統時脈' }).locator('[data-act=reply]').click();
      await page.keyboard.type('寫到一半');
      const store = disk(boot);
      store.comments.splice(1, 1);
      fs.writeFileSync(jsonOf(boot), review.stringify(store));
      if (reload) {
        page.on('dialog', (d) => d.accept().catch(() => {}));
        await page.reload();
      } else await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await page.waitForSelector('.rv-card textarea');
      await wait(400);
      assert.deepStrictEqual([await page.locator('.rv-card textarea').inputValue(), await head(page)], ['寫到一半', '待處理 3 則']);
      await page.locator('.rv-card [data-act=cancel]').click();
      assert.strictEqual(await until(() => head(page), (v) => v === '待處理 2 則', 3000), '待處理 2 則');
      assert.strictEqual(await page.locator('.rv-card').count(), 2);
    }, { md: DOC, before: beside(DOC, THREE) });
  }

  check('review again: a review copy made before the save says what is applied in it; the file waits', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '第二段文字', 'apply');
    await exportCopy(page);
    const sent = review.readCopy(fs.readFileSync(path.join(path.dirname(boot.mdPath), 'doc（審閱版）.html'), 'utf8')).data.comments;
    assert.deepStrictEqual(sent.map((c) => c.status), ['done', 'open', 'open']);
    assert.deepStrictEqual(states(boot), ['open', 'open', 'open']);
    await save(page);
    assert.deepStrictEqual(states(boot), ['done', 'open', 'open']);
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review again: applied, saved and taken back, it can be applied once more', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '第二段文字', 'apply');
    await save(page);
    await undo(page, '待處理 3 則');
    assert.deepStrictEqual(await until(() => buttons(page, '第二段文字'), (v) => v[0] === '套用'), ['套用', '標示完成', '回覆']);
    await press(page, '第二段文字', 'apply');
    await save(page);
    assert.deepStrictEqual([states(boot)[0], md(boot)], ['done', DOC.replace('第二段文字', '第二段說明')]);
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review again: a colleague deletes what was sent: it goes, or says so when it was dealt with', DESKTOP, async (page, boot) => {
    await opened(page);
    await press(page, '第二段文字', 'apply'); // not saved
    await press(page, '最後一段', 'reply');
    await page.keyboard.type('好');
    await press(page, '最後一段', 'send');
    const removed = disk(boot).comments.map((c) => ({ id: c.id, by: c.by, date: '2027-01-09T00:00:00.000Z' }));
    await take(page, ['a.html', copyOf([], { removed })]);
    assert.deepStrictEqual(await said(page), ['notice', '已匯入 0 則意見，撤回 3 則。']);
    assert.deepStrictEqual(disk(boot).comments.map((c) => [c.quote, !!c.withdrawn]), [['第二段文字', true], ['最後一段', true]]);
    const now = await cards(page);
    assert.deepStrictEqual([now.length, now.filter((t) => t.includes('審閱者已撤回')).length], [2, 2]);
    await take(page, ['b.html', copyOf([on(DOC, '系統時脈')])]);
    assert.deepStrictEqual(await said(page), ['notice', '沒有新的意見，這份之前已經匯入過了。'], 'an older copy does not bring it back');
    assert.strictEqual(await page.locator('.rv-card').count(), 2);
  }, { md: DOC, before: beside(DOC, THREE) });

  const WIDE = '前言\n\n| 欄 | ' + 'abcdefghijklmnopq'.split('').map((c) => c.repeat(18)).join(' | ') + ' |\n|' + '---|'.repeat(18) + '\n| 列 | ' + 'abcdefghijklmnopq'.split('').map((c) => c + '_' + 'v'.repeat(18)).join(' | ') + ' |\n';
  check('review again: a press on a card brings a cell far to the right into sight', DESKTOP, async (page) => {
    await opened(page);
    const seen = () => page.evaluate(() => {
      const r = [...(CSS.highlights.get('rv-on') || [])][0];
      if (!r) return null;
      const b = r.getBoundingClientRect();
      const e = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return !!e && r.startContainer.parentElement.contains(e);
    });
    for (const q of ['q_vvvvvvvvvvvvvvvvvv', 'a_vvvvvvvvvvvvvvvvvv']) {
      await page.locator('.rv-card', { hasText: q }).click({ position: { x: 20, y: 12 } });
      assert.strictEqual(await until(seen, (v) => v === true), true, q);
    }
  }, { md: WIDE, before: beside(WIDE, [on(WIDE, 'a_vvvvvvvvvvvvvvvvvv'), on(WIDE, 'q_vvvvvvvvvvvvvvvvvv')]) });

  for (const [what, text, n] of [['a paragraph', '第二段文字', 3], ['a cell', '同步重置', 2], ['an item', '裡面一項', 2], ['a list in a quote', '引言裡的項目', 3], ['a bold word', '平行資料', 2]]) {
    check('review again: ✕ puts the caret back where it was in ' + what, DESKTOP, async (page, boot) => {
      await opened(page);
      const line = page.locator('.content').getByText(text).last();
      await line.click();
      await page.keyboard.press('Home');
      const at = () => page.evaluate((t) => { const s = getSelection(); return s.focusNode.nodeType === 3 && s.focusNode.data.slice(0, s.focusOffset).endsWith(t); }, text.slice(0, n));
      for (let i = 0; i < 12 && !(await at()); i++) await page.keyboard.press('ArrowRight');
      await page.keyboard.type('改');
      await page.locator('.rv-card', { hasText: '系統時脈' }).click({ position: { x: 20, y: 12 } });
      await wait(300);
      await page.locator('.rv-head [data-act=close]').click();
      await page.keyboard.type('字');
      await menu(page, 'open');
      await until(() => page.locator('.rv-panel').isVisible(), (v) => v);
      await wait(200);
      await page.locator('.rv-head [data-act=close]').focus();
      await page.keyboard.press('Enter');
      await inText(page);
      await page.keyboard.type('好');
      await save(page);
      assert.strictEqual(md(boot), DOC.replace(text, text.slice(0, n) + '改字好' + text.slice(n)));
    }, { md: DOC, before: beside(DOC, [on(DOC, '系統時脈')]) });
  }

  check('review again: 套用 pressed on one comment after another: each is put in, in turn', DESKTOP, async (page, boot) => {
    await opened(page);
    await page.evaluate(() => { for (const b of [...document.querySelectorAll('.rv-card [data-act=apply]')]) { b.click(); b.click(); } });
    assert.strictEqual(await until(() => head(page), (v) => v === '待處理 0 則', 10000), '待處理 0 則');
    await save(page);
    assert.strictEqual(md(boot), DOC.replace('第二段文字', '第二段說明').replace('系統時脈', '主時脈').replace('最後一段', '末段'));
    await page.keyboard.press('Control+z');
    assert.strictEqual(await until(() => head(page), (v) => v === '待處理 1 則'), '待處理 1 則', 'one step each');
  }, { md: DOC, before: beside(DOC, THREE) });

  check('review: the four rows of 版本與審閱, by mouse and by keyboard', DESKTOP, async (page) => {
    let asked = null; // listened for from the start: the browser is told to hand it over a moment later
    page.on('filechooser', (c) => { asked = c; });
    await page.locator('[data-ed-tb="review"]').click();
    assert.deepStrictEqual(await page.locator('.ed-toolbar-menu [data-review]').evaluateAll((l) => l.map((b) => [b.innerText.trim(), !!b.querySelector('svg')])),
      [['比較版本', true], ['匯出審閱版', true], ['匯入意見', true], ['處理意見', true]]);
    await page.keyboard.press('Escape');
    for (const key of ['Alt+F10', 'ArrowRight', 'Enter', 'ArrowDown', 'ArrowDown', 'ArrowDown']) { await page.keyboard.press(key); await quiet(page); }
    await page.keyboard.press('Enter');
    const chooser = await until(async () => asked, (v) => v);
    assert.strictEqual(chooser.isMultiple(), true);
    await chooser.setFiles(files(['a.html', copyOf([on(DOC, '系統時脈')])]));
    await opened(page);
    assert.strictEqual(await head(page), '待處理 1 則');
  }, { md: DOC });

  check('review: a damaged file of comments is told of and kept as it is', DESKTOP, async (page, boot) => {
    await until(() => said(page), (v) => v);
    assert.deepStrictEqual(await said(page), ['error', '意見檔「doc.comments.json」的內容損壞，無法讀取。檔案保持原樣，請修復或移走後再試一次。']);
    await take(page, ['a.html', copyOf([on(DOC, '系統時脈')])]);
    assert.strictEqual((await said(page))[0], 'error');
    await exportCopy(page);
    assert.deepStrictEqual(await said(page), ['error', '意見檔「doc.comments.json」的內容損壞，無法匯出審閱版。檔案保持原樣，請修復或移走後再試一次。']);
    assert.strictEqual(fs.readFileSync(jsonOf(boot), 'utf8'), '{"version":1,');
  }, { md: DOC, before: async (page, boot) => fs.writeFileSync(jsonOf(boot), '{"version":1,') });

  check('review: a document without comments asks for nothing and looks as before; ✕ closes, 處理意見 opens once there is one', DESKTOP, async (page, boot) => {
    assert.strictEqual(await page.locator('.rv-panel').isVisible(), false);
    const left = () => page.evaluate(() => document.querySelector('.content').getBoundingClientRect().width);
    const was = await left();
    const row = page.locator('.ed-toolbar-menu [data-review="open"]');
    await page.locator('[data-ed-tb="review"]').click();
    await wait(300);
    assert.deepStrictEqual([await row.isDisabled(), fs.existsSync(jsonOf(boot))], [true, false]);
    await page.keyboard.press('Escape');
    // a file that came from elsewhere (git pull) while the page was open
    fs.writeFileSync(jsonOf(boot), storeOf(DOC, [on(DOC, '系統時脈')]));
    await page.locator('[data-ed-tb="review"]').click();
    await until(() => row.isEnabled(), (v) => v);
    await row.click();
    await opened(page);
    assert.strictEqual(await head(page), '待處理 1 則');
    await page.locator('.rv-head [data-act=close]').click();
    assert.strictEqual(await page.locator('.rv-panel').isVisible(), false);
    assert.strictEqual(await left(), was);
  }, { md: DOC });

  check('review: nothing of it is printed, in a screenshot or beside the Markdown', DESKTOP, async (page) => {
    await opened(page);
    const seen = () => page.evaluate(() => [getComputedStyle(document.querySelector('.rv-panel')).display, getComputedStyle(document.querySelector('.rv-layer')).display, (CSS.highlights.get('rv-mark') || { size: 0 }).size,
      getComputedStyle(document.querySelector('.page-layout')).paddingRight]);
    assert.deepStrictEqual(await seen(), ['block', 'block', 1, '320px']);
    await page.emulateMedia({ media: 'print' });
    assert.deepStrictEqual((await until(seen, (v) => v[2] === 0)).slice(0, 3), ['none', 'none', 0]);
    assert.notStrictEqual((await seen())[3], '320px');
    await page.emulateMedia({ media: 'screen' });
    assert.deepStrictEqual(await until(seen, (v) => v[2] === 1), ['block', 'block', 1, '320px']);
    await page.evaluate(() => document.body.setAttribute('data-capture-mode', ''));
    assert.deepStrictEqual((await seen()).slice(0, 2), ['none', 'none']);
    await page.evaluate(() => document.body.removeAttribute('data-capture-mode'));
    await page.locator('[data-ed-tb="view-split"], [data-ed-tb="view-mode"]').first().click();
    await quiet(page);
    if (await page.evaluate(() => document.documentElement.hasAttribute('data-ed-view'))) assert.deepStrictEqual((await seen()).slice(0, 2), ['none', 'none']);
  }, { md: DOC, before: beside(DOC, [on(DOC, '系統時脈'), on(DOC, places.OBJ)]) });

  check('review: on a phone the cards are at the foot, each button can be pressed and nothing runs over', PHONE, async (page) => {
    await opened(page);
    const box = await page.evaluate(() => { const r = document.querySelector('.rv-panel').getBoundingClientRect(); return [r.left, r.width, innerHeight - r.top, document.documentElement.scrollWidth]; });
    assert.deepStrictEqual(box, [0, 390, 250, 390]);
    for (const b of await page.locator('.rv-panel button').all()) assert.ok((await b.boundingBox()).height >= 36);
    await page.locator('.rv-card', { hasText: '最後一段' }).click({ position: { x: 20, y: 12 } });
    await until(() => page.evaluate(() => { const r = [...CSS.highlights.get('rv-on')][0].getBoundingClientRect(); return r.top > 44 && r.bottom < innerHeight - 250; }), (v) => v);
    await press(page, '最後一段', 'apply');
    const note = await page.evaluate(() => { const r = document.querySelector('.ed-conflict').getBoundingClientRect(); return r.bottom <= innerHeight - 250; });
    assert.ok(note, 'the notice stands above the cards');
  }, { md: DOC, before: beside(DOC, [on(DOC, '第二段文字'), on(DOC, '最後一段', { c: { suggest: '最後一行' } })]) });

  const LONG = Array.from({ length: 200 }, (_, i) => '## 第 ' + (i + 1) + ' 節\n\n這是第 ' + (i + 1) + ' 節的內文，**重點**在這裡。\n').join('\n');
  check('review: 200 comments', DESKTOP, async (page) => {
    await page.waitForFunction(() => document.querySelectorAll('.rv-panel .rv-card').length === 200);
    await until(() => page.evaluate(() => CSS.highlights.get('rv-mark').size), (v) => v === 200);
    const ms = async (run) => { const t = Date.now(); await run(); return Date.now() - t; };
    const choose = await page.evaluate(() => { const t = performance.now(); document.querySelectorAll('.rv-card')[150].click(); return Math.round(performance.now() - t); });
    const apply = await ms(async () => { await page.locator('.rv-card [data-act=apply]').nth(150).click(); await until(() => head(page), (v) => v === '待處理 199 則', 20000); });
    console.log('     200 comments on the edit page: a card chosen in ' + choose + ' ms, one applied in ' + apply + ' ms');
    assert.ok(choose < 1000 && apply < 10000);
  }, { md: LONG, before: beside(LONG, Array.from({ length: 200 }, (_, i) => on(LONG, '第' + (i + 1) + '節的內文', { c: { id: 'c-' + i, suggest: '第 ' + (i + 1) + ' 節的說明' } }))) });
};
