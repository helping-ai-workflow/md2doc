'use strict';
// The review copy (lib/review-copy.js) worked as the people it is sent to work it.
// Registered by test/reader-click.test.js. Notes: docs/claude/review.md.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const review = require('../../lib/review.js');
const { reviewCopy } = require('../../lib/review-copy.js');
const { readDocument } = require('../../lib/review-text.js');

const DOC = ['---', 'title: 傳送器', 'version: v1.3', '---', '',
  '# 傳送器規格', '',
  '## 1. 概述', '',
  '把**平行資料**轉成`串列`輸出，鮑率由 `baud_div` 設定，寬度 $W$ 為 8[^1]。', '',
  '第二段文字，tx_valid 保持不變。', '',
  '> 引言', '> - 清單裡的項目', '',
  '表 1：介面訊號', '',
  '| 訊號 | 說明 |', '|---|---|', '| `clk` | 系統時脈 |', '| `rst_n` | 同步重置，低電位有效 |', '',
  '```wavedrom', '{ signal: [{ name: "clk", wave: "p..." }] }', '```', '',
  '圖 1：交握時序', '',
  '## 2. 其他', '',
  '```js', 'const a = 1;', '```', '', 'tx_valid 保持不變。', '',
  '[^1]: 註腳內容', ''].join('\n');

module.exports = function (check, h) {
  const { fixtureUrl, loaded, settle, until, tmpDir, DESKTOP, PHONE } = h;
  const file = (url) => decodeURI(url.slice('file://'.length));
  // A review copy of `text`, of a document called `name`; `store` is what the author has already.
  function copyOf(name, text, store, id) {
    const html = fs.readFileSync(file(fixtureUrl('rv-' + name, text.split('\n'))), 'utf8');
    const made = review.newReview(store || review.newStore(), text, { id: id || 'r-' + name, date: '2027-01-02T03:04:05.000Z', day: '2027-01-02', name });
    const out = path.join(tmpDir, name + '（審閱版）.html');
    fs.writeFileSync(out, reviewCopy(html, made.data));
    return { url: 'file://' + encodeURI(out), html, out, store: made.store };
  }
  let once = null;
  const spec = () => once || (once = copyOf('uart_tx_spec', DOC));
  const open = async (page, url) => { await page.goto(url, { waitUntil: 'load' }); await loaded(page); };

  // Selects `text` (its n-th occurrence in the document, which may run over several
  // elements) as a press and a drag leave it; backwards when asked.
  const select = (page, text, o = {}) => page.evaluate(([want, n, back]) => {
    const main = document.getElementById('md2doc-content');
    const page = window.md2docReviewUi.readPage(main);
    let i = -1;
    const key = want.replace(/\s+/g, '');
    for (let k = 0; k <= n; k++) i = page.text.indexOf(key, i + 1);
    if (i < 0) throw new Error('not on the page: ' + want);
    const r = window.md2docReviewUi.rangeOf(page, i, key.length);
    (r.startContainer.parentElement || main).scrollIntoView({ block: 'center' });
    const s = getSelection();
    if (back) s.setBaseAndExtent(r.endContainer, r.endOffset, r.startContainer, r.startOffset); else s.setBaseAndExtent(r.startContainer, r.startOffset, r.endContainer, r.endOffset);
  }, [text, o.nth || 0, !!o.back]);
  async function write(page, o) {
    if (o.name) await page.fill('.rv-form [name=name]', o.name);
    if (o.text) await page.fill('.rv-form [name=text]', o.text);
    if (o.suggest) await page.fill('.rv-form [name=suggest]', o.suggest);
    await page.click('.rv-form [data-act=add]');
  }
  async function comment(page, text, o) {
    await select(page, text, o);
    await page.locator('.rv-float').click();
    await write(page, o);
  }
  const cards = (page) => page.locator('.rv-card[data-card]').evaluateAll((l) => l.map((c) => c.innerText.replace(/\n+/g, ' | ')));
  // What the marks stand on: the words of every highlight, [ordinary, of the chosen one].
  const marked = (page) => page.evaluate(() => ['rv-mark', 'rv-on'].map((n) => [...(CSS.highlights.get(n) || [])].map((r) => r.toString().replace(/\s+/g, ' ')).sort()));
  async function save(page, to) {
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('.rv-bar [data-act=save]')]);
    await d.saveAs(path.join(tmpDir, to));
    return { url: 'file://' + encodeURI(path.join(tmpDir, to)), html: fs.readFileSync(path.join(tmpDir, to), 'utf8'), name: d.suggestedFilename() };
  }

  check('review copy: comment on words, over formatting, a cell, a caption, a list in a quote; the cards and marks follow', DESKTOP, async (page) => {
    await open(page, spec().url);
    assert.strictEqual(await page.locator('.rv-bar').innerText().then((t) => t.replace(/\s+/g, ' ')), 'uart_tx_spec 審閱版 v1.3 0 則意見 儲存意見');
    await comment(page, '平行資料轉成串列輸出', { name: '審閱者甲', text: '說明一下', suggest: '並列資料轉成串列輸出' });
    await comment(page, '系統時脈', { text: '幾 MHz？' });
    await comment(page, '圖1：交握時序', { text: '標題太短' });
    await comment(page, '清單裡的項目', { text: '少一項', back: true });
    await comment(page, '設定，寬度W為8'.replace('W', '\uFFFC'), { text: '寬度可調嗎' });
    assert.deepStrictEqual(await cards(page), [
      '審閱者甲 | 平行資料轉成串列輸出 | 說明一下 | 建議改成：並列資料轉成串列輸出 | 編輯 | 刪除',
      '審閱者甲 | 設定，寬度 W 為 8 | 寬度可調嗎 | 編輯 | 刪除',
      '審閱者甲 | 清單裡的項目 | 少一項 | 編輯 | 刪除',
      '審閱者甲 | 系統時脈 | 幾 MHz？ | 編輯 | 刪除',
      '審閱者甲 | 圖 1：交握時序 | 標題太短 | 編輯 | 刪除',
    ]);
    const m = await marked(page);
    assert.strictEqual(m[0].length, 4);
    assert.ok(/^設定，寬度/.test(m[1][0]), 'the last one written is the chosen one: ' + m[1]);
    assert.strictEqual(await page.locator('.rv-count').innerText(), '5 則意見');
  });

  check('review copy: a press on a mark chooses its card, a press on a card shows its mark', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: '一' });
    await comment(page, '平行資料', { text: '二' });
    const at = async (text) => {
      await select(page, text);
      const b = await page.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); getSelection().removeAllRanges(); return [r.left + r.width / 2, r.top + r.height / 2]; });
      return b;
    };
    await page.mouse.click(...await at('系統時脈'));
    assert.deepStrictEqual(await marked(page), [['平行資料'], ['系統時脈']]);
    assert.ok(/系統時脈/.test(await page.locator('.rv-card.rv-sel').innerText()));
    await page.mouse.click(...await at('第二段文字'));
    assert.strictEqual(await page.locator('.rv-card.rv-sel').count(), 0, 'beside every mark nothing is chosen');
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator('.rv-card', { hasText: '系統時脈' }).click({ position: { x: 20, y: 12 } });
    assert.deepStrictEqual((await marked(page))[1], ['系統時脈']);
    const r = await page.evaluate(() => [...CSS.highlights.get('rv-on')][0].getBoundingClientRect().top);
    assert.ok(r > 44 && r < 900, 'it is on the screen: ' + r);
  });

  check('review copy: of a word that is there twice, the one that was selected', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, 'tx_valid 保持不變', { name: '審閱者甲', text: 'x', nth: 1 });
    assert.strictEqual(await page.evaluate(() => [...CSS.highlights.get('rv-on')][0].startContainer.parentElement.textContent), 'tx_valid 保持不變。');
  });

  check('review copy: a press on a diagram comments on it, 放大圖片 opens it, a second press chooses its comment', DESKTOP, async (page) => {
    await open(page, spec().url);
    const wave = page.locator('[id^="WaveDrom_Display_"]');
    await wave.click();
    assert.strictEqual(await page.locator('.rv-form q').innerText(), '圖 1：交握時序');
    assert.strictEqual(await page.locator('.rv-form [name=suggest]').count(), 0);
    assert.strictEqual(await page.locator('.lightbox').isVisible(), false);
    await page.fill('.rv-form [name=text]', '看不懂');
    await page.click('.rv-form [data-act=zoom]');
    assert.strictEqual(await page.locator('.lightbox').isVisible(), true);
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.lightbox').isVisible(), false);
    await write(page, { name: '審閱者甲' });
    assert.ok(await wave.evaluate((e) => e.classList.contains('rv-fig')));
    await page.mouse.click(600, 400);
    await wave.click();
    assert.strictEqual(await page.locator('.rv-card.rv-sel[data-card]').count(), 1);
    assert.strictEqual(await page.locator('.rv-form').count(), 0);
    await page.locator('.rv-float').click(); // one more on the same picture
    assert.strictEqual(await page.locator('.rv-form q').innerText(), '圖 1：交握時序');
  });

  check('review copy: backwards, a double click, over two paragraphs, past the document', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '為8。第二段文字', { name: '審閱者甲', text: '兩段', back: true });
    assert.ok(/為 8。 第二段文字/.test((await cards(page))[0]), (await cards(page))[0]);
    const p = await page.evaluate(() => { const c = [...document.querySelectorAll('code')].find((e) => e.textContent === 'rst_n'); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); return [r.left + 10, r.top + r.height / 2]; });
    await page.mouse.dblclick(...p);
    await page.locator('.rv-float').click();
    assert.strictEqual(await page.locator('.rv-form q').innerText(), 'rst_n');
    await page.click('.rv-form [data-act=cancel]');
    await page.evaluate(() => { const s = getSelection(); s.selectAllChildren(document.body); });
    await page.locator('.rv-float').click();
    assert.ok(/^傳送器規格/.test(await page.locator('.rv-form q').innerText()));
  });

  check('review copy: 儲存意見 makes the same file with the comments in it; the next person adds to it; it is an ordinary page still', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: '</script><img src=x onerror=alert(1)> "\'&', suggest: '<b>時脈</b>' });
    await page.evaluate(() => { document.head.append(document.createElement('style')); document.documentElement.setAttribute('data-from-an-extension', '1'); });
    const a = await save(page, 'a.html');
    assert.strictEqual(await page.locator('.rv-note').innerText(), '已存成「uart_tx_spec（已審閱）.html」，把這個檔案傳回給作者即可。');
    if (a.name !== 'download') assert.strictEqual(a.name, 'uart_tx_spec（已審閱）.html'); // Chromium without a UTF-8 locale
    assert.ok(!a.html.includes('data-from-an-extension') && !a.html.includes('<style></style>'));
    await open(page, a.url);
    assert.ok((await cards(page))[0].includes('</script><img src=x onerror=alert(1)>'), 'shown as it was written');
    assert.strictEqual(await page.locator('.rv-card img').count(), 0);
    assert.strictEqual(await page.evaluate(() => window.md2docReview.file()) === a.html, true, 'saved again it is the same file');
    // someone else, on another computer
    await page.evaluate(() => localStorage.clear());
    await open(page, a.url);
    assert.ok(!/編輯/.test((await cards(page))[0]), 'the words of another are not theirs to change');
    await comment(page, '低電位有效', { name: '審閱者乙', text: '同意' });
    const b = await save(page, 'b.html');
    const back = review.readCopy(b.html);
    assert.deepStrictEqual(back.data.comments.map((c) => [c.author, c.quote, c.text, c.suggest]), [['審閱者甲', '系統時脈', '</script><img src=x onerror=alert(1)> "\'&', '<b>時脈</b>'], ['審閱者乙', '低電位有效', '同意', undefined]]);
    // what the reader page shows is what the ordinary export shows
    const main = (html) => page.evaluate((s) => new DOMParser().parseFromString(s, 'text/html').getElementById('md2doc-content').innerHTML, html);
    assert.strictEqual(await main(b.html), await main(spec().html));
    assert.deepStrictEqual(review.locate(review.importData(spec().store, back.data, 'uart_tx_spec').store, DOC).map((w) => w.line + 1), [21, 22]);
  });

  check('review copy: what was not saved survives a reload and a closed tab, the half-written form too; leaving warns', DESKTOP, async (page) => {
    await open(page, spec().url);
    const warned = [];
    page.on('dialog', (d) => { warned.push(d.type()); d.accept(); });
    await comment(page, '系統時脈', { name: '審閱者甲', text: '第一則' });
    await select(page, '平行資料');
    await page.locator('.rv-float').click();
    await page.locator('.rv-form [name=text]').pressSequentially('寫到一半');
    await page.reload();
    await loaded(page);
    assert.deepStrictEqual(warned, ['beforeunload']);
    assert.strictEqual(await page.locator('.rv-form [name=text]').inputValue(), '寫到一半');
    assert.strictEqual(await page.locator('.rv-form q').innerText(), '平行資料');
    await page.click('.rv-form [data-act=add]');
    const other = await page.context().newPage(); // the tab was closed and the file is opened again
    await open(other, spec().url);
    assert.strictEqual((await cards(other)).length, 2);
    await save(other, 'c.html');
    await other.reload();
    await loaded(other);
    assert.strictEqual((await cards(other)).length, 2, 'still there in the file that was sent');
    await other.close();
  });

  check('review copy: one\'s own comment is changed and deleted, 復原 brings it back; saving takes the words in the form', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: '第一版' });
    await page.click('.rv-card [data-act=edit]');
    await page.fill('.rv-form [name=text]', '第二版');
    await page.click('.rv-form [data-act=add]');
    assert.ok(/第二版/.test((await cards(page))[0]));
    await page.click('.rv-card [data-act=remove]');
    assert.ok(/還沒有意見。/.test(await page.locator('.rv-cards').innerText()));
    assert.deepStrictEqual(await marked(page), [[], []]);
    await page.click('.rv-note button');
    assert.ok(/第二版/.test((await cards(page))[0]));
    await page.click('.rv-card [data-act=edit]');
    await page.fill('.rv-form [name=text]', '第三版');
    const f = await save(page, 'd.html');
    assert.deepStrictEqual(review.readCopy(f.html).data.comments.map((c) => c.text), ['第三版']);
  });

  check('review copy: an empty form is refused; a second comment does not lose the first half-written one', DESKTOP, async (page) => {
    await open(page, spec().url);
    await select(page, '系統時脈');
    await page.locator('.rv-float').click();
    await page.click('.rv-form [data-act=add]');
    assert.strictEqual(await page.locator('.rv-note').innerText(), '請先輸入意見。');
    await page.fill('.rv-form [name=text]', '寫到一半');
    await select(page, '平行資料');
    await page.locator('.rv-float').click();
    assert.strictEqual(await page.locator('.rv-form [name=text]').inputValue(), '寫到一半');
    assert.strictEqual(await page.locator('.rv-form q').innerText(), '系統時脈');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.rv-form').count(), 1, 'Esc does not throw written words away');
  });

  check('review copy: with the keyboard alone', DESKTOP, async (page) => {
    await open(page, spec().url);
    await select(page, '系統時脈');
    await until(() => page.locator('.rv-float').isVisible(), Boolean);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    await page.keyboard.type('審閱者甲');
    await page.keyboard.press('Tab');
    await page.keyboard.type('從鍵盤來的');
    await page.keyboard.press('Control+Enter');
    assert.ok(/審閱者甲.*從鍵盤來的/.test((await cards(page))[0]), (await cards(page))[0]);
    await page.locator('[id^="WaveDrom_Display_"]').focus();
    await page.keyboard.press('Enter');
    assert.strictEqual(await page.evaluate(() => document.activeElement.name), 'text');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.rv-form').count(), 0);
  });

  check('review copy: Chinese typed through an input method', DESKTOP, async (page) => {
    await open(page, spec().url);
    await select(page, '系統時脈');
    await page.locator('.rv-float').click();
    await page.fill('.rv-form [name=name]', '審閱者甲');
    await page.focus('.rv-form [name=text]');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'ㄕˊ', selectionStart: 2, selectionEnd: 2 });
    await page.evaluate(() => { const e = new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }); document.activeElement.dispatchEvent(e); });
    assert.strictEqual(await page.locator('.rv-form').count(), 1, 'a key of the input method is not ours');
    await cdp.send('Input.insertText', { text: '時脈要幾MHz' });
    await page.click('.rv-form [data-act=add]');
    assert.ok(/時脈要幾MHz/.test((await cards(page))[0]));
  }, null, { engines: ['chromium'] });

  check('review copy: phone, by touch: the panel is below, nothing is wider than the screen', PHONE, async (page) => {
    await open(page, spec().url);
    const shape = () => page.evaluate(() => {
      const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom].map(Math.round); };
      return { cards: r('.rv-cards'), save: r('.rv-bar button'), wide: document.documentElement.scrollWidth };
    });
    const s = await shape();
    assert.deepStrictEqual([s.cards, s.wide], [[0, 726, 390, 844], 390]); // only the words that say how to begin
    assert.deepStrictEqual(await page.evaluate(() => { const c = document.querySelector('.rv-cards'); return c.scrollHeight <= c.clientHeight; }), true);
    assert.ok(s.save[0] > 52 && s.save[2] <= 334 && s.save[3] <= 44, 'between ☰ and the theme button: ' + s.save);
    await select(page, '系統時脈');
    await page.locator('.rv-float').tap();
    await write(page, { name: '審閱者甲', text: '手機上寫的' });
    assert.ok(/手機上寫的/.test((await cards(page))[0]));
    assert.deepStrictEqual((await shape()).cards, [0, 594, 390, 844]);
    await page.locator('[id^="WaveDrom_Display_"]').tap();
    assert.strictEqual(await page.locator('.rv-form').count(), 1);
    await page.click('.rv-form [data-act=cancel]');
    await page.tap('#sidebar-toggle');
    await settle(page);
    await page.locator('.toc a', { hasText: '其他' }).tap();
    await settle(page);
    const top = await page.evaluate(() => [...document.querySelectorAll('h2')].find((e) => /其他/.test(e.textContent)).getBoundingClientRect().top);
    assert.ok(top > 44 && top < 560, 'the heading is between the bar and the panel: ' + top);
  }, { hasTouch: true });

  check('review copy: phone: what is commented on is in sight above the form; 留意見 never stands over the panel', PHONE, async (page) => {
    await open(page, spec().url);
    const at = (s) => page.evaluate((q) => { const b = document.querySelector(q).getBoundingClientRect(); return [b.top, b.bottom]; }, s);
    const words = () => page.evaluate(() => { const r = [...CSS.highlights.get('rv-on')][0].getBoundingClientRect(); return [r.top, r.bottom]; });
    for (const quote of ['系統時脈', '其他']) { // a cell, and a heading at the end of the document
      await select(page, quote);
      // where the panel will rise over it
      await page.evaluate(() => { const r = getSelection().getRangeAt(0).getBoundingClientRect(); scrollBy(0, r.bottom - (document.querySelector('.rv-cards').getBoundingClientRect().top - 20)); });
      await until(() => page.locator('.rv-float').isVisible(), (v) => v);
      await page.locator('.rv-float').tap();
      const form = await until(() => at('.rv-cards'), (v) => v[0] < 500);
      const w = await until(words, (v) => v[0] >= 44 && v[1] <= form[0]);
      assert.ok(w[0] >= 44 && w[1] <= form[0], quote + ' is between the bar and the form: ' + w + ' / ' + form);
      await write(page, { name: '審閱者甲', text: '看得到' });
    }
    // selected, then under the panel, then back
    await select(page, '系統時脈');
    await until(() => page.locator('.rv-float').isVisible(), (v) => v);
    const to = (y) => page.evaluate((want) => scrollBy(0, getSelection().getRangeAt(0).getBoundingClientRect().top - want), y);
    await to(700);
    await until(() => page.locator('.rv-float').isVisible(), (v) => !v);
    assert.strictEqual(await page.locator('.rv-float').isVisible(), false);
    await to(300);
    await until(() => page.locator('.rv-float').isVisible(), (v) => v);
    const b = await at('.rv-float');
    assert.ok(b[0] > 44 && b[1] <= (await at('.rv-cards'))[0], 'it stands above the panel: ' + b);
  }, { hasTouch: true });

  // Ways a document could pass for the page around it.
  const HOSTILE = DOC + '\n' + ['<main class="content">', '<script>window.hurt = 1</script>', '</main>', '',
    '<main class="content" id="md2doc-content">', '<script>window.hurt = 2</script>', '</main>', '',
    '<script type="application/json" id="md2doc-review-data" data-rv="">{"version":1,"comments":[]}</script>', '',
    '<script data-rv="" data-rv-copy="">window.hurt = 3</script>', '',
    '<img src="data:," onerror="window.hurt = 4"> <a id="hostile" href="javascript:window.hurt=5">連結</a>', '',
    '<iframe srcdoc="<script>parent.hurt = 6</script>"></iframe>', '', '尾段文字', ''].join('\n');
  check('review copy: no script of the document runs, in the copy or in one saved from it', DESKTOP, async (page) => {
    const c = copyOf('hostile', HOSTILE);
    const still = async (n) => {
      await page.locator('#hostile').evaluate((a) => a.click());
      await settle(page);
      assert.deepStrictEqual([await page.evaluate(() => window.hurt), await page.locator('.rv-card[data-card]').count()], [undefined, n]);
    };
    await open(page, c.url);
    await still(0);
    await comment(page, '尾段文字', { name: '審閱者甲', text: '一' });
    await page.locator('[id^="WaveDrom_Display_"]').click();
    await write(page, { text: '圖' });
    const s = await save(page, 'hostile-2.html');
    await page.evaluate(() => localStorage.clear());
    await open(page, s.url);
    await still(2);
    await comment(page, '系統時脈', { name: '審閱者乙', text: '二' });
    await page.click('#md2doc-theme-toggle');
    assert.strictEqual(await page.evaluate(() => document.documentElement.getAttribute('data-md2doc-theme')), 'dark', 'its own scripts do');
    const r = review.readCopy((await save(page, 'hostile-3.html')).html);
    assert.deepStrictEqual(r.data.comments.map((x) => x.text), ['一', '圖', '二']);
  });

  // Without the footnote: its link, coming after, would close an open <a>.
  const LAST = DOC.replace('[^1]。', '。').replace('\n[^1]: 註腳內容\n', '');
  // What the document leaves open would go on over the tools behind it.
  const OPEN = { 'a name': '<a name="top">', 'a id in a line': '文字 <a id="x">錨點', b: '<b>粗', font: '<font color="red">紅', table: '<table><tr><td>格', select: '<select><option>選',
    comment: '<!-- 沒關', textarea: '<textarea>框', 'open quote': '<div title="沒關>字', svg: '<svg width="9" height="9"><g>', script: '<script>window.hurt = 1', template: '<template><p>樣板',
    plaintext: '<plaintext>純文字', noscript: '<noscript><p>請開啟 &amp; <b>腳本</b></p></noscript>', 'noscript open': '<noscript><p>請開啟 <!-- x', several: '<i><table><tr><td><b><a href="#x">' };
  for (const [what, tag] of Object.entries(OPEN)) {
    check('review copy: a document with an end tag missing is commented on and saved: ' + what, DESKTOP, async (page) => {
      const c = copyOf('open-' + what.replace(/ /g, '-'), LAST + '\n' + tag + '\n');
      await open(page, c.url);
      assert.strictEqual(await page.locator('.rv-bar').isVisible(), true);
      assert.strictEqual(await page.locator('.rv-failed').count(), 0);
      assert.strictEqual(await page.evaluate(() => !!document.querySelector('.rv-cards').closest('main')), false, 'the tools stand beside the document');
      await comment(page, '系統時脈', { name: '審閱者甲', text: '一' });
      const one = await save(page, 'open-1.html');
      await page.evaluate(() => localStorage.clear());
      await open(page, one.url);
      assert.deepStrictEqual([await page.locator('.rv-card[data-card]').count(), (await marked(page))[0]], [1, ['系統時脈']]);
      await page.evaluate(() => window.md2docReview.file());
      const two = await save(page, 'open-2.html');
      assert.strictEqual(two.html, one.html, 'saved again, it is the same file');
      assert.strictEqual(review.readCopy(two.html).data.comments[0].text, '一');
      assert.strictEqual(await page.evaluate(() => window.hurt), undefined);
      if (what === 'noscript') assert.ok(two.html.includes(tag), 'its source as it was written');
    });
  }

  check('review copy: when the tools cannot start the page says so', DESKTOP, async (page) => {
    const c = copyOf('broken', DOC);
    const out = path.join(tmpDir, 'broken-2.html');
    fs.writeFileSync(out, c.html && fs.readFileSync(c.out, 'utf8').replace('"version":1,"name"', '"version":1;"name"'));
    await page.goto('file://' + encodeURI(out), { waitUntil: 'load' });
    assert.strictEqual(await page.locator('.rv-failed').innerText(), '無法顯示意見工具，這個檔案不能留意見。請告訴傳給您的人。');
    assert.strictEqual(await page.evaluate(() => { const r = document.querySelector('.rv-failed').getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2).className; }), 'rv-note rv-failed', 'nothing stands over it');
  });

  check('review copy: a comment deleted after it was sent is told of, 復原 takes that back, the next person passes it on', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: '一' });
    await comment(page, '平行資料', { text: '二' });
    const sent = review.readCopy((await save(page, 'gone-1.html')).html).data;
    assert.deepStrictEqual(sent.removed, []);
    const gone = page.locator('.rv-card', { hasText: '系統時脈' }).locator('[data-act=remove]');
    await gone.click();
    await page.locator('.rv-note button').click();
    assert.deepStrictEqual(review.readCopy(await page.evaluate(() => window.md2docReview.file())).data.removed, []);
    await new Promise((r) => setTimeout(r, 600));
    await gone.click();
    const s = await save(page, 'gone-2.html');
    const was = sent.comments.find((c) => c.text === '一');
    const told = review.readCopy(s.html).data;
    assert.deepStrictEqual([told.comments.map((c) => c.text), told.removed.map((r) => [r.id, r.by])], [['二'], [[was.id, was.by]]]);
    await page.evaluate(() => localStorage.clear());
    await open(page, s.url);
    await comment(page, '引言', { name: '審閱者乙', text: '三' });
    assert.deepStrictEqual(review.readCopy((await save(page, 'gone-3.html')).html).data.removed, told.removed);
  });

  check('review copy: a double press and a key held down are one press', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: '一' });
    await comment(page, '平行資料', { text: '二' });
    await select(page, '第二段文字');
    await page.locator('.rv-float').dblclick();
    await page.fill('.rv-form [name=text]', '三');
    await page.locator('.rv-form [data-act=add]').dblclick();
    assert.deepStrictEqual([await page.locator('.rv-count').innerText(), await page.locator('.rv-form').count()], ['3 則意見', 0]);
    await page.locator('.rv-card', { hasText: '平行資料' }).locator('[data-act=remove]').dblclick();
    assert.strictEqual(await page.locator('.rv-count').innerText(), '2 則意見', 'the next card is left alone');
    let n = 0;
    page.on('download', () => { n++; });
    await page.locator('.rv-bar [data-act=save]').dblclick();
    await settle(page);
    await new Promise((r) => setTimeout(r, 300));
    assert.strictEqual(n, 1);
    await select(page, '引言');
    await page.locator('.rv-float').click();
    await page.fill('.rv-form [name=text]', '四');
    await page.locator('.rv-form [data-act=add]').focus();
    for (let i = 0; i < 4; i++) await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    assert.deepStrictEqual([await page.locator('.rv-count').innerText(), await page.locator('.rv-form').count()], ['3 則意見', 0]);
  });

  check('review copy: dark, paper, screenshot mode, the outline', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, '系統時脈', { name: '審閱者甲', text: 'x' });
    await page.locator('[id^="WaveDrom_Display_"]').click();
    await write(page, { text: 'y' });
    await page.click('#md2doc-theme-toggle');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.querySelector('.rv-card')).backgroundColor), 'rgb(42, 42, 45)');
    // Whether the dark mark's colour is on the screen where the commented words are.
    const mark = async () => {
      const clip = await page.evaluate(() => { const td = [...document.querySelectorAll('td')].find((e) => e.textContent === '系統時脈'); td.scrollIntoView({ block: 'center' }); const b = td.getBoundingClientRect(); return { x: b.left, y: b.top, width: b.width, height: b.height }; });
      const png = (await page.screenshot({ clip })).toString('base64');
      return page.evaluate(async (data) => {
        const img = new Image();
        img.src = 'data:image/png;base64,' + data;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.width;
        c.height = img.height;
        const g = c.getContext('2d');
        g.drawImage(img, 0, 0);
        const px = g.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (Math.abs(px[i] - 77) < 6 && Math.abs(px[i + 1] - 68) < 6 && Math.abs(px[i + 2] - 23) < 6) n++;
        return n > 50;
      }, png);
    };
    assert.strictEqual(await mark(), true);
    await page.locator('.toc a', { hasText: '其他' }).click();
    await settle(page);
    const top = await page.evaluate(() => [...document.querySelectorAll('h2')].find((e) => /其他/.test(e.textContent)).getBoundingClientRect().top);
    assert.ok(top >= 44, 'the heading is clear of the bar: ' + top);
    const seen = () => page.evaluate(() => ['.rv-bar', '.rv-cards'].map((s) => getComputedStyle(document.querySelector(s)).display).concat(getComputedStyle(document.querySelector('.rv-fig')).outlineStyle));
    await page.emulateMedia({ media: 'print' });
    assert.deepStrictEqual([await seen(), await mark()], [['none', 'none', 'none'], false]);
    await page.emulateMedia({ media: 'screen' });
    await page.click('#capture-mode-toggle');
    await settle(page);
    assert.deepStrictEqual([await seen(), await mark()], [['none', 'none', 'none'], false]);
    await page.keyboard.press('Escape');
    assert.deepStrictEqual((await seen())[0], 'flex');
  });

  check('review copy: the page\'s own search moves no mark', DESKTOP, async (page) => {
    await open(page, spec().url);
    await comment(page, 'tx_valid 保持不變', { name: '審閱者甲', text: 'x' });
    await page.fill('#doc-search-input', 'tx_valid');
    await page.keyboard.press('Enter');
    await until(() => page.locator('#md2doc-content mark').count(), (n) => n > 0);
    assert.deepStrictEqual(await until(() => marked(page), (m) => m[1].length && /保持/.test(m[1][0])), [[], ['tx_valid 保持不變']]);
  });

  check('review copy: the page says what lib/review-text.js reads in the source', DESKTOP, async (page) => {
    const ui = ['review-place.js', 'review-ui.js'].map((f) => fs.readFileSync(path.join(__dirname, '..', '..', 'lib', f), 'utf8'));
    for (const f of ['test/fixtures/roundtrip.md', 'test/fixtures/roundtrip-lists.md', 'docs/readme/demo.md', 'docs/claude/edit-page.md', 'README.md']) {
      const text = fs.readFileSync(path.join(__dirname, '..', '..', f), 'utf8');
      await open(page, fixtureUrl('rv-read-' + path.basename(f, '.md'), text.split('\n')));
      for (const s of ui) await page.evaluate(s);
      let shown = await page.evaluate(() => window.md2docReviewUi.readPage(document.getElementById('md2doc-content')).text);
      let read = readDocument(text).text;
      if (f.endsWith('demo.md')) [shown, read] = [shown, read].map((t) => t.replace(/[:：]/g, '')); // places.inSource()
      let i = 0;
      while (i < read.length && shown[i] === read[i]) i++;
      assert.ok(shown === read, f + ' differs at ' + i + ': page ' + JSON.stringify(shown.substr(i - 10, 40)) + ', source ' + JSON.stringify(read.substr(i - 10, 40)));
    }
  });

  check('review copy: 200 comments', DESKTOP, async (page) => {
    const text = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'claude', 'edit-page.md'), 'utf8');
    const d = readDocument(text).text;
    const places = require('../../lib/review-place.js');
    const store = { version: 1, reviews: [{ id: 'r0', label: 'v1', date: '2027-01-01T00:00:00.000Z', source: text }], comments: [] };
    for (let i = 0; i < 200; i++) store.comments.push({ id: 'c' + i, review: 'r0', by: 'w', author: '審閱者甲', date: '2027-01-01T00:00:00.000Z', quote: 'q' + i, text: '意見 ' + i, status: 'open', place: places.placeAt(d, Math.floor(i * (d.length - 20) / 200), 12) });
    await open(page, copyOf('many', text, store).url);
    const marks = await marked(page);
    assert.strictEqual(marks[0].length, 200);
    const ms = await page.evaluate(() => new Promise((done) => {
      const t0 = performance.now();
      document.querySelectorAll('.rv-card')[150].click();
      const worked = performance.now() - t0;
      requestAnimationFrame(() => setTimeout(() => done([Math.round(worked), Math.round(performance.now() - t0)])));
    }));
    console.log('     200 comments: a card chosen in ' + ms[0] + ' ms, drawn in ' + ms[1] + ' ms');
    assert.ok(ms[0] < 400, String(ms));
  });

  check('review copy: an answer and a done mark come along; what was changed is told; a hostile data block does no harm', DESKTOP, async (page) => {
    const places = require('../../lib/review-place.js');
    const d = readDocument(DOC).text;
    const at = (q) => places.placeAt(d, d.indexOf(q), q.length);
    const c = (id, more) => Object.assign({ id, review: 'r0', by: 'w', author: '審閱者甲', date: '2027-01-01T00:00:00.000Z', quote: '系統時脈', text: '意見' + id, status: 'open', place: at('系統時脈') }, more);
    const store = { version: 1, reviews: [{ id: 'r0', label: 'v1', date: '2027-01-01T00:00:00.000Z', source: DOC }], comments: [
      c('c1', { status: 'done', replies: [{ id: 'a', from: 'author', text: '已補上' }] }), c('c2', { place: at('低電位有效'), quote: '低電位有效' }), c('c3', { place: null, author: '<img src=x onerror="window.hurt=1">', text: 'x'.repeat(1e5) })] };
    await open(page, copyOf('second', DOC.replace('低電位', '高電位'), store, 'r-second').url);
    const list = await cards(page);
    assert.ok(/^審閱者甲 \| 低電位有效 \| 原文已修改 \| 意見c2/.test(list[0]), list[0]);
    assert.ok(/^審閱者甲 已完成 \| 系統時脈 \| 意見c1 \| 作者：已補上$/.test(list[2]), list[2]);
    assert.strictEqual(await page.evaluate(() => window.hurt), undefined);
    assert.ok(await page.locator('.rv-card').nth(1).evaluate((e) => e.offsetHeight) < 500, 'a very long comment scrolls in its card');
    assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth), 1440);
  });
};
