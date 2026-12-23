'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const D = require('../lib/drawio.js');
const { renderMarkdown } = require('../lib/md2doc.js');

const twoPages = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'drawio-two-pages.drawio'), 'utf8');
const notDrawio = fs.readFileSync(
  path.join(__dirname, 'fixtures', 'not-drawio.xml'), 'utf8');

// renderMarkdown()'s srcDir is derived from its srcPath argument
// (path.dirname), not an opts field — that path need not itself exist, only
// its directory (SRC_DIR is only ever used to resolve relative asset refs
// against, never read itself).
async function renderMdToHtml(md, opts) {
  opts = opts || {};
  const srcDir = opts.srcDir || __dirname;
  const fakeSrcPath = path.join(srcDir, '__drawio_test__.md');
  const { html } = await renderMarkdown(md, fakeSrcPath, {});
  return html;
}

// A baked `.drawio` block nests N `.drawio-page` divs inside the outer div
// (`<div class="drawio" data-drawio-pages="..."><div class="drawio-page">…
// </div>…</div>`), so a naive non-greedy `<div class="drawio"[\s\S]*?<\/div>`
// stops at the FIRST `</div>` it meets — the close of the first inner page,
// not the outer block — and silently truncates every block to its first
// page. Extract by tracking div-nesting depth instead.
function extractDrawioBlocks(html) {
  const out = [];
  // `[^>]*` after the pages attribute, not `>`: the box also carries
  // role/aria-label when the markdown image had alt text (final review R5),
  // and pinning the open tag to one exact attribute list here would make this
  // helper silently return zero blocks — which reads as "the render produced
  // nothing", not "the helper is out of date".
  const openRe = /<div class="drawio" data-drawio-pages="[^"]*"[^>]*>/g;
  let m;
  while ((m = openRe.exec(html)) !== null) {
    const tagRe = /<div\b[^>]*>|<\/div>/g;
    tagRe.lastIndex = openRe.lastIndex;
    let depth = 1;
    let end = openRe.lastIndex;
    let t;
    while (depth > 0 && (t = tagRe.exec(html)) !== null) {
      depth += t[0] === '</div>' ? -1 : 1;
      end = tagRe.lastIndex;
    }
    out.push(html.slice(m.index, end));
    openRe.lastIndex = end;
  }
  return out;
}

(async () => {

// 判別
assert.strictEqual(D.isDrawioXml(twoPages), true, '<mxfile> 必須被認出來');
assert.strictEqual(D.isDrawioXml(notDrawio), false,
  '根元素是 <catalog> 的 XML 不得被當成 drawio');
assert.strictEqual(D.isDrawioXml('<mxGraphModel><root/></mxGraphModel>'), true,
  '單頁的 <mxGraphModel> 也是 drawio');
assert.strictEqual(D.isDrawioXml(''), false, '空字串不是 drawio');
assert.strictEqual(D.isDrawioXml('not xml at all'), false, '非 XML 不是 drawio');
// 註解與宣告不得干擾判別
assert.strictEqual(
  D.isDrawioXml('<?xml version="1.0"?>\n<!-- hi -->\n<mxfile><diagram/></mxfile>'),
  true, 'XML 宣告與註解在前面時仍須認得出來');

// --- 惡意輸入：前綴相同但不是 drawio 的標籤，不得誤判為真 ---
assert.strictEqual(D.isDrawioXml('<mxfilex></mxfilex>'), false,
  '<mxfilex> 只是前綴撞名，不是 <mxfile>');
assert.strictEqual(D.isDrawioXml('<mxGraphModelFoo/>'), false,
  '<mxGraphModelFoo> 只是前綴撞名，不是 <mxGraphModel>');
assert.strictEqual(D.isDrawioXml('<mxfileWrapper><mxfile/></mxfileWrapper>'), false,
  '真正的根元素是 <mxfileWrapper>，藏在裡面的 <mxfile> 不算數');

// --- 惡意輸入：註解裡藏假的 <mxfile>，根元素其實是別的東西 ---
assert.strictEqual(
  D.isDrawioXml('<!-- pretend this is <mxfile> content --><catalog/>'),
  false, '註解裡出現 <mxfile> 字樣不可以讓判別失準，根元素其實是 <catalog>');
assert.strictEqual(
  D.isDrawioXml('<!-- a --><!-- b: <mxGraphModel> --><!-- c --><mxfile></mxfile>'),
  true, '連續多個註解都要被跳過，真正根元素是最後的 <mxfile>');

// --- 惡意輸入：DOCTYPE / 註解 / 宣告以任意順序混雜在前面 ---
assert.strictEqual(
  D.isDrawioXml('  \n<!DOCTYPE foo>\n<!-- c1 --><?xml version="1.0"?>\n<mxfile></mxfile>'),
  true, 'DOCTYPE、註解、XML 宣告不論出現順序都要能跳過');

// --- 惡意輸入：自我封閉、沒有屬性也沒有子節點的根標籤 ---
assert.strictEqual(D.isDrawioXml('<mxfile/>'), true,
  '沒有屬性、自我封閉的 <mxfile/> 仍然是 drawio');
assert.strictEqual(D.isDrawioXml('<mxGraphModel/>'), true,
  '沒有屬性、自我封閉的 <mxGraphModel/> 仍然是 drawio');

// 頁名
assert.deepStrictEqual(D.pageNamesOf(twoPages), ['Architecture', 'Flow']);
assert.deepStrictEqual(D.pageNamesOf('<mxGraphModel><root/></mxGraphModel>'), [''],
  '單頁檔回一個空名字，代表「有一頁、沒有名字」');

// --- 惡意輸入：<diagram> 沒有 name 屬性，要回空字串而不是 undefined ---
assert.deepStrictEqual(
  D.pageNamesOf('<mxfile><diagram id="p1"><mxGraphModel/></diagram></mxfile>'),
  [''], '<diagram> 缺 name 屬性時要回空字串，之後 resolvePageIndex 用 indexOf 比對才不會炸掉');
assert.strictEqual(
  D.pageNamesOf('<mxfile><diagram id="p1"><mxGraphModel/></diagram></mxfile>')[0],
  '', '缺 name 屬性的頁名必須是空字串，不能是 undefined');

// --- 惡意輸入：mxfile 前面也混雜 DOCTYPE，頁名解析要能穿過去看到 <diagram> ---
assert.deepStrictEqual(
  D.pageNamesOf('<!DOCTYPE foo>\n<mxfile><diagram name="X"/></mxfile>'),
  ['X'], 'DOCTYPE 在 <mxfile> 前面時，頁名解析仍要正確找到 <diagram name>');

// fragment 解析
const names = ['Architecture', 'Flow'];
assert.strictEqual(D.resolvePageIndex(names, 'Flow'), 1, '頁名');
assert.strictEqual(D.resolvePageIndex(names, '2'), 1, '1-based 數字');
assert.strictEqual(D.resolvePageIndex(names, '1'), 0);
assert.strictEqual(D.resolvePageIndex(names, ''), 0, '沒有 fragment 就是第一頁');
assert.strictEqual(D.resolvePageIndex(names, 'Nope'), 0,
  '解不出來的頁名退回第一頁，不丟例外');
assert.strictEqual(D.resolvePageIndex(names, '99'), 0,
  '超出範圍的數字退回第一頁');
assert.strictEqual(D.resolvePageIndex(names, '0'), 0,
  '0 不是合法的 1-based 頁碼，退回第一頁');

// 烤 SVG（需要 Chromium，比上面的純函式慢，放在檔案最後）
{
  const svgs = await D.bakeDrawioSvg(twoPages);
  assert.strictEqual(svgs.length, 2, '兩頁必須各得到一份 SVG');
  assert.ok(/^<svg[\s>]/.test(svgs[0].trim()), '第一頁必須是 <svg> 開頭');
  assert.ok(svgs[0].includes('ARCH_BOX'),
    '第一頁的 SVG 必須含第一頁的內容。Got: ' + svgs[0].slice(0, 200));
  assert.ok(svgs[1].includes('FLOW_BOX'),
    '第二頁的 SVG 必須含第二頁的內容。Got: ' + svgs[1].slice(0, 200));
  assert.ok(!svgs[0].includes('FLOW_BOX'),
    '第一頁不得混進第二頁的內容');

  for (const svg of svgs) {
    assert.ok(!/viewer\.diagrams\.net/.test(svg),
      '烤出來的 SVG 不得含任何 viewer.diagrams.net 的 URL —— 那會讓離線破圖');
    assert.ok(!/<script/i.test(svg),
      '烤出來的 SVG 不得含 <script>');
  }
}

// 壞掉的來源：回報而不是靜默給空白
{
  let threw = null;
  try { await D.bakeDrawioSvg('<mxfile><diagram>NOT XML</diagram></mxfile>'); }
  catch (e) { threw = e; }
  assert.ok(threw, '壞掉的來源必須丟出可辨識的錯誤，不得靜默回空白');
}

// ── Task 4: 端到端 —— renderer.image 判別 + bakeDrawio post-pass ──────────

// 端到端：從 markdown 到 HTML
{
  const html = await renderMdToHtml(
    '# Doc\n\n![arch](drawio-two-pages.drawio)\n\n![flow](drawio-two-pages.drawio#Flow)\n',
    { srcDir: path.join(__dirname, 'fixtures') });

  assert.ok(!html.includes('data-drawio-src'),
    '烤完之後不得留下未處理的佔位元素');
  assert.ok(!html.includes('viewer-static'),
    '輸出的 HTML 不得夾帶 viewer');
  assert.ok(!/viewer\.diagrams\.net/.test(html),
    '輸出的 HTML 不得含任何 diagrams.net 的 URL');

  const blocks = extractDrawioBlocks(html);
  assert.strictEqual(blocks.length, 2, '兩個圖片參照 → 兩個 drawio 區塊');

  // 第一個沒有 fragment → 顯示第一頁
  assert.ok(/<svg[^>]*>(?:(?!hidden)[\s\S])*?ARCH_BOX/.test(blocks[0]) ||
            blocks[0].indexOf('ARCH_BOX') < blocks[0].indexOf('FLOW_BOX'),
    '第一個區塊預設顯示 Architecture');
  assert.strictEqual((blocks[0].match(/<svg/g) || []).length, 2,
    '多頁必須全部烤進去（切頁不需要引擎）');
  assert.strictEqual((blocks[0].match(/hidden/g) || []).length, 1,
    '兩頁中恰好一頁沒有 hidden');

  // #Flow → 第二頁是可見的那一頁。
  // 注意：`hidden` 屬性長在包住每一頁的 `<div class="drawio-page">` 上，不在
  // `<svg>` 標籤本身（產出是 `<div class="drawio-page"[ hidden]><svg>…`）—— 用
  // `.split(/<svg/)` 之後往後找 `hidden` 找不到東西，因為它在 `<svg` 之前，不
  // 是之後。改成切 `<div class="drawio-page"` 本身：沒有 hidden 的那一頁在切
  // 開後緊接著就是 `>`，有 hidden 的則是 ` hidden>`。
  // v3.41.0：指定了分頁就只放那一頁，別頁的內容不得留在輸出裡。
  const pageSegments = blocks[1].split('<div class="drawio-page"').slice(1);
  assert.strictEqual(pageSegments.length, 1, '#Flow 只放一頁');
  assert.ok(pageSegments[0].startsWith('>'), '#Flow 那一頁是可見的');
  assert.ok(blocks[1].includes('FLOW_BOX') && !blocks[1].includes('ARCH_BOX'),
    '#Flow 的區塊只能有 Flow 頁的內容');
}

// 不是 drawio 的 .xml → 行為與今天完全相同
{
  const html = await renderMdToHtml('![x](not-drawio.xml)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(!html.includes('class="drawio"'),
    '根元素不是 mxfile 的 XML 不得被當成 drawio');
  assert.ok(html.includes('not-drawio.xml'),
    '它必須維持今天的行為：原樣留著那個參照');
}

// 烤製失敗必須留下看得見的佔位，不能靜默變空白
{
  const badDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'md2doc-drawio-bad-'));
  fs.writeFileSync(path.join(badDir, 'bad.drawio'),
    '<mxfile><diagram name="Bad">NOT XML</diagram></mxfile>', 'utf8');
  const html = await renderMdToHtml('![bad](bad.drawio)\n', { srcDir: badDir });
  assert.ok(!html.includes('data-drawio-src'),
    '失敗也要走過 bake post-pass，不得留下未處理的佔位元素');
  assert.ok(html.includes('drawio-failed'),
    '渲染失敗必須留下帶有 drawio-failed class 的可見佔位元素');
  assert.ok(/<div class="drawio drawio-failed"><p>[^<]+<\/p><\/div>/.test(html),
    '佔位元素必須帶錯誤訊息文字，不能是空白');
  fs.rmSync(badDir, { recursive: true, force: true });
}

// 沒有 drawio 的文件不得因此開瀏覽器：makeLazyBrowserRef().get() 全程不得被呼叫
{
  const md2doc = require('../lib/md2doc.js');
  // 探針：monkey-patch lib/chromium.js 的 launchChromium（md2doc 開瀏覽器的唯一入口，
  // 每次呼叫時才從模組物件取用）來偵測是否有人嘗試開瀏覽器。puppeteer 25 起是 ESM，
  // require('puppeteer') 拿到的是唯讀的 module namespace，不能再直接改它的 launch。
  // bakeDrawio()/makeLazyBrowserRef() 只有在 data-drawio-src 出現時才會開瀏覽器，
  // 所以這裡用計數變數配合 monkey-patch。
  const chromium = require('../lib/chromium.js');
  let launchCount = 0;
  const origLaunch = chromium.launchChromium;
  chromium.launchChromium = function (...args) {
    launchCount++;
    return origLaunch.apply(this, args);
  };
  try {
    const html = await renderMdToHtml('# No drawio here\n\nJust text and a normal image reference.\n');
    assert.ok(html.includes('No drawio here'));
    assert.strictEqual(launchCount, 0,
      '沒有 drawio 參照的文件渲染不得開啟瀏覽器，got launchCount=' + launchCount);
  } finally {
    chromium.launchChromium = origLaunch;
  }
}

// ── Task 5: 切頁 UI —— 條件式注入 ────────────────────────────────────────

// 多頁：必須注入 sheet bar 的 CSS，頁名以 base64 JSON 帶著
{
  const html = await renderMdToHtml('![a](drawio-two-pages.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(html.includes('.drawio-sheetbar'),
    '多頁時必須注入 sheet bar 的 CSS');
  const attr = (html.match(/data-drawio-pages="([^"]*)"/) || [])[1];
  assert.ok(attr, 'sheet bar 需要頁名屬性');
  assert.deepStrictEqual(
    JSON.parse(Buffer.from(attr, 'base64').toString('utf8')),
    ['Architecture', 'Flow'],
    '頁名以 base64 JSON 帶著 —— 頁名可以含任何字元，不能用分隔字元');
}
// 單頁不該付出多頁的代價
{
  const html = await renderMdToHtml('![a](single.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(!html.includes('drawio-sheetbar'),
    '單頁檔不得出現 sheet bar');
}


// ── 最終審查 B2：SVG 內文裡的 $$ / $& / $' / $` 不得被當成替換樣式 ─────────
//
// bakeDrawio() 把烤好的 SVG 套回 htmlStr 時用的是 String.prototype.replace。
// 只要「替換字串」是產生出來的內容（而不是字面常數），replace 就會去解讀
// 裡面的 $$ / $& / $` / $'：$$ 變成單一個 $（標籤靜默錯字）、$& 會把整個
// 佔位元素 —— 連同整份 .drawio 的 base64 —— 塞回輸出中間。bakeGraphviz()
// 兩百行之上用的是 callback 形式，所以沒有這個問題。
{
  const html = await renderMdToHtml('![money](drawio-dollar.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });

  assert.ok(!html.includes('data-drawio-src'),
    '$& 不得把佔位元素（含整份 .drawio 的 base64）重新塞回輸出');
  assert.ok(html.includes('DOLLARDOLLAR$$END'),
    '標籤裡的 $$ 必須原樣留著，不得被 replace 收斂成單一個 $');
  assert.ok(html.includes('AMP$&amp;END'),
    '標籤裡的 $& 必須原樣留著');
  assert.ok(html.includes('TICK$`END'),
    '標籤裡的 $` 必須原樣留著');
  assert.ok(html.includes("QUOTE$'END"),
    "標籤裡的 $' 必須原樣留著");
}

// ── 最終審查 R5：![alt](x.drawio) 的 alt 必須變成烤好那顆盒子的無障礙名稱 ──
{
  const html = await renderMdToHtml('![Architecture overview](single.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(!html.includes('data-drawio-alt'),
    '烤完之後不得留下未處理的 alt 佔位屬性');
  assert.match(html, /<div class="drawio"[^>]*\srole="img"[^>]*>/,
    '單頁（沒有 sheet bar）的盒子用 role="img"');
  assert.match(html, /<div class="drawio"[^>]*\saria-label="Architecture overview"[^>]*>/,
    'alt 文字必須變成 aria-label');
}
// 多頁的盒子裡面還有 sheet bar 的按鈕，role="img" 會把它們從無障礙樹上藏掉，
// 所以多頁用 role="group"（一樣可以有名字，但子節點仍然看得到）。
{
  const html = await renderMdToHtml('![Two sheets](drawio-two-pages.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.match(html, /<div class="drawio"[^>]*\srole="group"[^>]*aria-label="Two sheets"[^>]*>/,
    '多頁的盒子用 role="group" 並帶 aria-label');
}
// alt 是空的就不要生出空的 aria-label —— 沒有名字比有一個空名字好。
{
  const html = await renderMdToHtml('![](single.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  // 斷言必須只看那顆盒子：整份 HTML 裡本來就有 aria-label（側欄開關按鈕、
  // lightbox runtime 生出來的按鈕），拿整份字串來斷言會永遠是紅的。
  const box = (html.match(/<div class="drawio"[^>]*>/) || [])[0];
  assert.ok(box, '應該要有一顆烤好的 drawio 盒子');
  assert.ok(!/aria-label/.test(box),
    '沒有 alt 時不得生出 aria-label，got ' + box);
  assert.ok(!/\srole=/.test(box),
    '沒有 alt 時不得生出 role，got ' + box);
}
// alt 走的是 marked already-escaped 的字串（跟 <img alt="..."> 同一份），
// 所以引號 / & / < 都已經是 HTML 實體，可以原樣進屬性。
{
  const html = await renderMdToHtml('![A "q" & <b>](single.drawio)\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(html.includes('aria-label="A &quot;q&quot; &amp; &lt;b&gt;"'),
    'alt 裡的引號 / & / < 必須以 HTML 實體進屬性，不得破壞屬性');
}

// ── 最終審查 R9：佔位元素的形狀只能有一份來源 ───────────────────────────
//
// 產出端與比對端相距約四千行，只靠逐字元相同的屬性順序達成一致。它們漂開
// 的後果是靜默的（jobs 收到 0 筆，整份 .drawio 的 base64 原樣出貨在一顆空
// div 裡），所以這裡守的是「不得再有第二份手寫的形狀」。
{
  const libSrc = fs.readFileSync(
    path.join(__dirname, '..', 'lib', 'md2doc.js'), 'utf8');
  for (const lit of ['<div class="drawio" data-drawio-src=',
                     '<div class="graphviz" data-graphviz-src=']) {
    assert.strictEqual(libSrc.split(lit).length - 1, 0,
      '佔位元素的開頭標籤不得再被手寫出來一次：' + lit);
  }
}
// 兩種引擎的佔位元素同時出現在一份文件裡時，兩邊都必須被吃乾淨。
{
  const html = await renderMdToHtml(
    '# Both\n\n![d](single.drawio)\n\n```dot\ndigraph { a -> b }\n```\n',
    { srcDir: path.join(__dirname, 'fixtures') });
  assert.ok(!html.includes('data-drawio-src') && !html.includes('data-drawio-alt'),
    'drawio 佔位元素必須被 bakeDrawio() 全部吃掉');
  assert.ok(!html.includes('data-graphviz-src'),
    'graphviz 佔位元素必須被 bakeGraphviz() 全部吃掉');
  assert.ok(/<div class="graphviz"><svg/.test(html), 'dot 必須真的烤成 SVG');
}

// ── v3.23.0 (perf)：一顆瀏覽器一個 viewer 頁、一份 render 每份 xml 只烤一次 ──
//
// 重用的 viewer 頁畫出來的 SVG 必須與全新頁面逐位元組相同：三個 fixture、
// 每一頁、在同一頁上連畫兩輪（第 2..8 張圖），對照各自一顆新瀏覽器的結果。
{
  const puppeteer = require('puppeteer');
  const fixtures = ['single.drawio', 'drawio-two-pages.drawio', 'drawio-dollar.drawio']
    .map((f) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8'));
  const fresh = [];
  for (const xml of fixtures) fresh.push(await D.bakeDrawioSvg(xml));   // own browser each
  const browser = await puppeteer.launch({
    headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  });
  try {
    const before = D.stats();
    for (let round = 0; round < 2; round++) {
      for (let k = 0; k < fixtures.length; k++) {
        const svgs = await D.bakeDrawioSvg(fixtures[k], { browser });
        assert.deepStrictEqual(svgs, fresh[k],
          '重用的 viewer 頁畫出的 SVG 必須與全新頁面相同（fixture ' + k + '，第 ' + (round + 1) + ' 輪）');
      }
    }
    // 並行的呼叫在同一頁上依序執行，結果各自正確。
    const parallel = await Promise.all(fixtures.map((xml) => D.bakeDrawioSvg(xml, { browser })));
    assert.deepStrictEqual(parallel, fresh, '同一顆瀏覽器上的並行烤圖結果必須與依序相同');
    // 壞掉的來源丟錯，但不弄壞頁面：下一張照常、仍是同一頁。
    let threw = null;
    try { await D.bakeDrawioSvg('<mxfile><diagram>NOT XML</diagram></mxfile>', { browser }); }
    catch (e) { threw = e; }
    assert.ok(threw, '壞掉的來源在共用頁上也必須丟錯');
    assert.deepStrictEqual(await D.bakeDrawioSvg(fixtures[0], { browser }), fresh[0],
      '壞來源之後，共用頁畫出的下一張圖必須照舊');
    const after = D.stats();
    assert.strictEqual(after.viewerPageOpens - before.viewerPageOpens, 1,
      '一顆瀏覽器只開一個 viewer 頁（addScriptTag 一次）。Got ' + (after.viewerPageOpens - before.viewerPageOpens));
  } finally {
    await browser.close();
  }
}

// 一份 render：四個參照指向兩個檔案 → 只烤兩次、只開一個 viewer 頁；html 與
// bodyHtml 共用同一份結果（以前 html 和 bodyHtml 各烤一次，10 個參照烤 20 次）。
{
  const before = D.stats();
  const { html, bodyHtml } = await renderMarkdown(
    '# R\n\n![a](single.drawio)\n\n![b](drawio-two-pages.drawio#Flow)\n\n' +
    '![c](single.drawio)\n\n![d](drawio-two-pages.drawio)\n',
    path.join(__dirname, 'fixtures', '__drawio_test__.md'), {});
  const after = D.stats();
  assert.strictEqual(after.bakes - before.bakes, 2,
    '每份不同的 .drawio 內容一份 render 只烤一次。Got ' + (after.bakes - before.bakes));
  assert.strictEqual(after.viewerPageOpens - before.viewerPageOpens, 1,
    '一份 render 只開一個 viewer 頁。Got ' + (after.viewerPageOpens - before.viewerPageOpens));
  assert.strictEqual(extractDrawioBlocks(html).length, 4, 'html 四個 drawio 區塊');
  assert.deepStrictEqual(extractDrawioBlocks(bodyHtml), extractDrawioBlocks(html),
    'bodyHtml 的 drawio 區塊必須與 html 的逐位元組相同');
}

// 呼叫端給的 memo 跨 render 有效（編輯伺服器的 session memo）：第二次 render 不烤；
// 內容一變就是新 key、重烤。
{
  const memo = D.createSvgMemo();
  const fake = path.join(__dirname, 'fixtures', '__drawio_test__.md');
  const md = '![a](single.drawio)\n';
  const first = await renderMarkdown(md, fake, { editMode: true, drawioMemo: memo });
  const mid = D.stats();
  const second = await renderMarkdown(md, fake, { editMode: true, drawioMemo: memo });
  assert.strictEqual(D.stats().bakes - mid.bakes, 0, '同一份 memo 的第二次 render 不得再烤');
  assert.strictEqual(second.html, first.html, 'memo 命中的 render 必須與第一次逐位元組相同');
  assert.strictEqual(memo.size, 1);
  const third = await renderMarkdown('![a](drawio-two-pages.drawio)\n', fake, { editMode: true, drawioMemo: memo });
  assert.strictEqual(D.stats().bakes - mid.bakes, 1, '不同內容必須重烤');
  assert.ok(third.html.includes('FLOW_BOX'));
}

console.log('drawio.test.js OK');
})().catch((e) => { console.error(e); process.exit(1); });
