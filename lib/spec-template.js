'use strict';
// v3.28.0 (19): the new-spec template `md2doc --new <file.md>` writes. The
// owner-approved content, verbatim; `<…>` are placeholders for the author
// (none of them is an HTML tag name, so each renders as the text it is).
// The metadata are bold-key lines (the reader's 「文件資訊」 grid), not front
// matter, each ended by a hard break (the backslash form, which the editor writes
// too): without it the edit page and other Markdown viewers run them into one line.
// `date` is today's local date, YYYY-MM-DD.
function localDate(d) {
  const t = d || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return t.getFullYear() + '-' + p(t.getMonth() + 1) + '-' + p(t.getDate());
}

function specTemplate(date) {
  const day = date || localDate();
  const F = '\x60\x60\x60';
  return [
    '# <模組名稱>設計規格書',
    '',
    '**版本:** 0.1\\',
    '**作者:** <姓名>\\',
    '**狀態:** 草稿\\',
    '**日期:** ' + day,
    '',
    '## 修訂紀錄',
    '',
    '| 版本 | 日期 | 作者 | 說明 |',
    '|---|---|---|---|',
    '| 0.1 | ' + day + ' | <姓名> | 初稿 |',
    '',
    '## 1. 概述',
    '',
    '### 1.1 目的',
    '',
    '<這個模組做什麼、為什麼需要它。>',
    '',
    '### 1.2 範圍',
    '',
    '<涵蓋與不涵蓋的部分。>',
    '',
    '## 2. 名詞定義',
    '',
    '| 名詞 | 說明 |',
    '|---|---|',
    '| <縮寫> | <全名與意思> |',
    '',
    '## 3. 介面訊號',
    '',
    '| 訊號 | 方向 | 寬度 | 說明 |',
    '|---|---|---|---|',
    '| \x60clk\x60 | in | 1 | 系統時脈 |',
    '| \x60rst_n\x60 | in | 1 | 非同步重置，低電位有效 |',
    '',
    '## 4. 功能描述',
    '',
    F + 'mermaid',
    'flowchart LR',
    '  A[輸入] --> B[處理] --> C[輸出]',
    F,
    '',
    '## 5. 時序',
    '',
    F + 'wavedrom',
    '{ "signal": [',
    '  {"name":"clk","wave":"p......."},',
    '  {"name":"valid","wave":"01..0..."},',
    '  {"name":"data","wave":"x3.4x...","data":["D0","D1"]}',
    ']}',
    F,
    '',
    '## 6. 暫存器',
    '',
    '| 位址 | 名稱 | 位元 | 存取 | 重置值 | 說明 |',
    '|---|---|---|---|---|---|',
    '| 0x00 | CTRL | [0] | RW | 0 | 啟用 |',
    '',
    '## 7. 驗證計畫',
    '',
    '- [ ] <測試項目>',
    '',
    '## 8. 待決事項',
    '',
    '- [ ] <問題>',
    '',
  ].join('\n');
}

module.exports = { specTemplate, localDate };
