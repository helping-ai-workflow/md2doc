'use strict';
// v3.2.1 detach census — 會 detach 聚焦編輯面的 DOM 寫入，逐一標註處置。
//
// ⚠ 這張表是【人工維護】的。處置 (b)（抑制該同步區間的 focusout）是呼叫
// 堆疊性質而非語彙性質 —— 實測 20 個站點只有 4 個在語彙上識別得出來，所以
// 沒有任何正則或無呼叫圖的語彙工具能自動判定歸屬。新增站點【不會】被自動
// 偵測；偵測責任在「用產品」的 review 席位與 code review。不要相信這個檔案
// 會替你抓到新站點，它只保證表上既有的每一項仍然存在且仍是所標註的種類。
//
// ⚠ 2026-09-06 審查追加的、比上一段更強的一條：這張表【出生時就可能不完整】，
// 不是只有「之後新增的站點會漏」而已。初版就漏了四個站點，而那四個在 v3.2.0
// （c50f20a）已經一字不差地存在 —— 逐 needle 數過：`editEl.innerHTML = state;`
// 在 c50f20a 與 HEAD 都是 2 個、`editEl.innerHTML = burst.original;` 都是 1 個、
// `textEl.innerHTML = '';` 都是 1 個。本分支一個新站點都沒加，是表本身生下來
// 就缺了四列。
//
// 漏法有名字，下一個維護者請【按名字】查：「收了 table 變體、漏了平版雙胞胎」。
// 初版收了 tableBurstUndo()/tableBurstRedo()，卻沒收與它們逐行對稱的
// burstUndo()/burstRedo()；也收了 revertBurstAndEnd() 的 `editEl.blur();`，
// 卻沒收【同一個函式裡更前面】那一行 `editEl.innerHTML = burst.original;`
// （那一列的「已先歸零」理由蓋不到它 —— 它跑在 `currentBurst = null;` 之前）。
// 補表時的機械檢查因此是兩題，兩題都答完才算收完一列：
//   Q1 這個函式有沒有 table / 非 table 的對稱雙胞胎？雙胞胎收了沒？
//   Q2 這個【函式裡】還有沒有第二行會寫 DOM 的敘述？本列記的是哪一行？
// ⚠ 2026-09-10（T21）第三種漏法，跟上面那一種不同、也要按名字查：「只數了
// burst / table 那幾個函式，沒數選取工具列那條路上的行內手術」。extractRangeInto()
// 的 `el.appendChild(range.extractContents())` 與 dropEmptied() 的
// `x.el.parentNode.removeChild(x.el)` 從本分支加進來就一直不在表上 —— 它們不在
// 任何 burst 函式裡，兩題機械檢查（雙胞胎、同函式第二行）都問不到它們。第三題
// 因此是：Q3 這一版新增/改動的程式碼裡，還有沒有【不在 burst 家族】但會寫 DOM
// 的敘述？本輪同時補進 T21 item 1 自己新增的兩個站點（restoreDiscardedBurst()
// 的兩支），總數 25 -> 29。
const assert = require('assert');
const fs = require('fs');
const path = require('path');

// client.js 與從它搬出去的 lib/editor/page/ 各檔：站點跟著功能搬家，表照樣查得到。
const SRC = require('./tools/client-source.js').clientSource()
  .split('\n');

// { fn, needle, disposition, why }
// needle 必須是該行上可辨識的片段；行號刻意不入表（會漂移）。少數站點的
// needle 文字與另一個站點逐字相同（例如 restore()/commit() 都寫
// `blockEl.innerHTML = original;`，revertBurstAndEnd()/handleBurstKeydown()
// 都寫 `editEl.blur();`，burstUndo()/burstRedo() 都寫
// `editEl.innerHTML = state;`）—— 這是量測出來的事實（兩個函式真的共用那一行
// 逐字內容），不是抄寫錯誤；hits >= 1 的斷言容許這種情況，不強求 hits === 1。
const CENSUS = [
  // ── (a) 先清 session 再寫 DOM ──────────────────────────────────────────
  { fn: 'applyFullRender()', needle: "contentEl.innerHTML = j.parts.join('\\n');", disposition: 'a',
    why: 'fallback 全量置換；v3.2.1 Task 3 把 activeEditor 清除上移到它之前。currentBurst 在兩種情況下都未覆蓋 —— branch1/branch3 的 7 個重入實測靠 switching 單飛快取遮蓋，不是靠這次的 teardown 順序關閉' },
  { fn: 'applyPatch()', needle: 'contentEl.removeChild(children[i]);', disposition: 'a',
    why: '只移除 replaceSpan；條件式那一發 teardown（`document.body.contains(blockEl) && blockEl.querySelector(\'.ed-raw\')`）仍在 DOM patch 之後求值，服務的是「落在保留前綴／後綴裡的 raw 編輯器要撐過 patch」這件事，不得整批比照 Task 3 上移。**另有一道 v3.4.0 (Task 7 item 1) 的 pre-mutation 收窄歸零**，在這個 `removeChild()` 迴圈之前、只吃 `activeEditor.blockEl` 落在 `plan.replaceSpan` 內的情況（該 block 自己這次就要被換掉，不是「撐過 patch」那一族）——修的是「raw-edit 提交衍生新 block 時，自己的 removeChild 同步 focusout 重入 commit() 兩次」那個洞，範圍窄於 Task 3 的無條件上移，兩道歸零並存、不衝突' },
  { fn: 'openRawEditor()', needle: "blockEl.innerHTML = '';", disposition: 'none',
    why: 'UNMEASURED as a detacher —— 37 次驅動手勢裡這裡永遠是在 activeElement === BODY 時執行到的（T35, G2），不需要處置' },
  { fn: 'restore()', needle: 'blockEl.innerHTML = original;', disposition: 'a',
    why: 'Escape/✕ 丟棄；這是 R1 —— T1 disk 落到 "Hello paraXYZ"、T37 disk 落到 "| one | two |TTT"，REENTRY branch6 兩次都是 ae=true。v3.2.1 Task 1 把 activeEditor 清除上移到它之前' },
  { fn: 'commit()', needle: 'blockEl.innerHTML = original;', disposition: 'a',
    why: '`activeEditor = null` 在寫入之前；T32 測到 focusout 落在 ed-cancel、無分支匹配、disk 乾淨' },
  { fn: 'openRawViaGutter()', needle: 'dyingBurst.editEl.innerHTML = dyingBurst.original;', disposition: 'a',
    why: 'v3.2.1 Task 2：`currentBurst = null` 在這個 innerHTML 寫入之前已先執行（`dyingBurst = currentBurst; currentBurst = null;` 之後才寫 `dyingBurst.editEl.innerHTML =`）；table 重入分支的判斷式是 `currentBurst.blockType === \'table\'`，currentBurst 已為 null 時該分支不會匹配，與 restore()/commit() 同一種「先歸零再寫」樣式' },
  { fn: 'revertTableBurstAndEnd()', needle: 'tableEl.innerHTML = burst.original;', disposition: 'a',
    why: 'T6：focusout 帶 burst=null，無重入' },
  { fn: 'tableBurstUndo()', needle: 'tableEl.innerHTML = state;', disposition: 'b',
    why: '(b) lexical —— 在 suppressTableFocusout = true/false 這對指派之間；T3 測到 sup=[true,false]' },
  { fn: 'tableBurstRedo()', needle: 'tableEl.innerHTML = state;', disposition: 'b',
    why: '(b) lexical —— 同一個 suppressTableFocusout span；T3 測到 sup=[true,false]' },
  { fn: 'restoreDiscardedBurst() 的表格分支', needle: 'tableEl.innerHTML = typed;', disposition: 'b',
    why: '(b) lexical —— tableBurstUndo() 的雙胞胎（T21 item 1 新增），寫在自己的 suppressTableFocusout = true/false 之間。這一個【確實會 detach】而且量得到：實測 Escape → Ctrl+Z 在儲存格上，賦值當下 activeElement 由 TD.ed-wys-cell 變成 BODY 並同步送出 blur + focusout（驅動的手勢是「在儲存格裡打字 → Escape → Ctrl+Z」）—— 拿掉那對旗標，這一發 focusout 會在 burst 還活著的時候走進 resolveBurst()' },
  { fn: 'retagCell()', needle: 'next.appendChild(cell.firstChild);', disposition: 'b',
    why: '(b) DYNAMIC —— 只有透過呼叫者 rebuildTableSections()（再上一層 performRowDrop()）開的 suppressTableFocusout span 才被抑制，本身不在任何 span 的語彙範圍內' },
  { fn: 'rebuildTableSections()', needle: '(i === 0 ? thead : tbody).appendChild(row);', disposition: 'b',
    why: '(b) DYNAMIC —— T13 測到 sup=[true,false]；detach 的寫入是這一行而非 performRowDrop() 自己的程式碼' },
  { fn: 'performColDrop()', needle: 'cells.forEach((c) => row.appendChild(c));', disposition: 'b',
    why: '(b) lexical —— 在自己的 suppressTableFocusout = true/false 之間；T18 測到 sup=[true,false]' },
  { fn: 'deleteRow()', needle: 'rowEl.parentElement.removeChild(rowEl);', disposition: 'none',
    why: 'T12/T28：.ed-te-menu 點擊先把焦點移到存活的儲存格，這裡執行時焦點已經不在被砍的列上，零 focusout' },
  { fn: 'deleteColumn()', needle: 'if (cell) row.removeChild(cell);', disposition: 'none',
    why: '同 deleteRow()：T12/T28 測到焦點在點擊當下已先移出被砍的欄，這裡執行時零 focusout' },
  { fn: 'deleteColumn()', needle: 'cg.removeChild(cg.children[colIndex]);', disposition: 'none',
    why: '同 deleteRow()/deleteColumn()（cell）：T12/T28 測到 .ed-te-menu 點擊已先把焦點移到存活的儲存格，這裡執行時焦點已經不在被砍的欄上，零 focusout' },
  { fn: 'removeListItem()', needle: 'blockEl.parentNode.removeChild(blockEl);', disposition: 'b',
    why: '(b) DYNAMIC —— 透過 `mutateListRun(() => removeListItem(li))`（呼叫端）開的 span 抑制；T9 測到 sup=[false,true]' },
  { fn: 'performListItemDrop()', needle: 'liEls.forEach((el) => { el.parentNode.insertBefore(el, refEl); });', disposition: 'b',
    why: '(b) lexical —— 在 mutateListRun() 的 callback 內；T20 測到 sup=[false,true]' },
  // v3.17.12 R4(a)：needle 由 `textEl.innerHTML = '';` 改成逐一移除非註解子節點（註解要留下）。同一個站點、同一個
  // span；新寫法重新量過（ledger probe/census.js，Chromium）：對聚焦的 .ed-li-text 跑這個迴圈，零 focus 事件、
  // activeElement 不變、元素仍在文件裡。下面 why 裡的量測是 innerHTML 版本時做的，保留作紀錄。
  { fn: "handleLiKeydown() 空項目 Enter 的 outdent 分支（不是 removeListItem()）", needle: "if (c.nodeType !== 8) textEl.removeChild(c);", disposition: 'b+d',
    why: "(b) lexical —— 寫在同一個 mutateListRun(() => { ... }) callback 內（outdentListItem(li) 成功之後那一行），整段 suppressLiFocusout 為 true。同時也是 (d)：目標 textEl 就是聚焦的 .ed-li-text 本身，probe 驅動真實手勢（巢狀項目按到空、再按 Enter）實測【這一次賦值本身】零 focusout —— 該次按鍵唯一的 blur/focusout 出現在賦值【之後】，且緊接著一組 focus/focusin 把焦點放回同一顆 .ed-li-text。旁邊原始碼那句「an innerHTML assignment on the focused node triggers the very same Chromium unfocus quirk」與這次量測不符（對照組：直接對聚焦的 contenteditable 寫 innerHTML = '' 也沒有任何 focus 事件）；本列保留 (b) 不是因為那句話成立，而是因為這一行【確實】落在 span 內，而 span 對同 callback 內 outdentListItem() 的 DOM 搬移是必要的" },
  // v3.10.0：leaveSourceMode()（ta.remove()，'none'，T33）與 enterSourceMode()
  // （contentEl.hidden = true，'none'，T33）兩列已刪除 —— 整份原始碼模式連同
  // 這兩個函式一併移除，站點不存在了，不是漏掉。
  // v3.2.1 Task 8：applyPreviewEditability() 那一列（disposition 'none'，T34）
  // 已刪除 —— preview 模式連同該函式一併移除，站點不存在了，不是漏掉。
  // ── (c) 先移開焦點 ─────────────────────────────────────────────────────
  { fn: 'revertBurstAndEnd()', needle: 'editEl.blur();', disposition: 'a+c',
    why: 'T5：`currentBurst = null` 在它之前的同一個函式裡已先執行，所以 blur() 觸發的 focusout 帶 burst=null、無重入；檔案自己的鄰近註解也記載這是 (a)+(c) 組合站點。⚠ 本列【只】登記 blur() 這一行 —— 同函式更前面那行 `editEl.innerHTML = burst.original;` 跑在歸零【之前】，這個理由蓋不到它，它自己在下面 (d) 區另有一列' },
  { fn: 'handleBurstKeydown()', needle: 'editEl.blur();', disposition: 'c',
    why: '(c) —— Enter（非 Shift）走這裡；委派的 focusout handler 把它轉成 resolveBurst() 呼叫，僅列舉、未個別驅動測量' },
  // ── (d) 寫入的目標就是聚焦元素本身 —— 根本沒有 detach ───────────────────
  // (a)/(b)/(c) 三種處置都在回答同一個問題：「detach 觸發的同步 focusout 重入
  // commit 邏輯，怎麼擋？」(d) 的答案是【那個 focusout 從來沒發生過】。
  //
  // 非 table 的 burst，currentBurst.editEl 就是那顆唯一聚焦的 contenteditable
  // —— client.js 自己在 focusout handler 裡就這樣寫：「a table burst spans MANY
  // focusable cells (unlike paragraph/heading/list, where burst.editEl IS the
  // one focused surface)」。對它寫 innerHTML 只換掉【子樹】，聚焦元素自己沒有
  // 被移除，Chromium 那個「移除聚焦節點前先跑 unfocus 修正」的步驟因此不會跑。
  // 這正是 table 雙胞胎需要 (b) 而平版不需要的原因：tableBurstUndo() 的
  // tableEl 是整個 <table>、聚焦的是儲存格（會被 detach）；burstUndo() 的
  // editEl 就是聚焦面自己（不會）。
  //
  // 【怎麼確定的】不是推論，是驅動量測（一次性 probe，已刪除）：用
  // Object.defineProperty 把 innerHTML setter 包在 editEl 這一顆節點上，賦值
  // 前後各記一次 document.activeElement 與 Selection，另在 document 上掛 capture
  // 期的 focus / focusin / blur / focusout，並計數 /api/render 與 /api/save。
  // 五個情境全部同一個結果 —— 賦值前後 activeElement 不變、兩次記錄之間沒有任何
  // focus 事件、零網路請求：
  //   1. burst 中 Ctrl+Z（burstUndo）
  //   2. burst 中 Ctrl+Z 再 Ctrl+Y（burstRedo）
  //   3. burst 中 Escape（revertBurstAndEnd 的 innerHTML 寫入）
  //   4. 插入符停在 text node 第 5 個字元時的 Ctrl+Z（確認被 detach 的是子節點）
  //   5. 對照組：直接對聚焦的 .ed-wys-armed 寫 `innerHTML = ''`
  // 情境 3 該手勢唯一的 blur/focusout 來自四行之後那個明寫的 editEl.blur()，
  // 也就是下面倒數第二列已經登記的那個站點，而那時 currentBurst 已是 null。
  //
  // 【editEl === document.activeElement 這個前提本身也查了控制流】，不是假設：
  // handleBurstKeydown() 是這三個函式【唯一】的呼叫者（各一處，同一個 if 鏈），
  // 它傳進去的是 e.target.closest('.ed-wys-armed')，而且函式開頭就
  // `if (!currentBurst || currentBurst.editEl !== editEl) return;`；委派層在它
  // 【之前】先把 .ed-wys-cell 短路給 handleTableCellKeydown()，所以 table burst
  // 根本到不了這三個函式。連「點在 armed 面裡的行內 <a> 上」都實測過
  // （<a> 是可聚焦元素，是唯一想得到的反例）：activeElement 仍是 host。
  //
  // 【placeCaretAtEnd() 補的是插入符，不是焦點】。它的函式體只有
  // createRange / selectNodeContents / collapse(false) / removeAllRanges /
  // addRange，沒有呼叫 focus()。需要它是因為量到 Chromium 在 innerHTML 賦值後
  // 把選取塌成 (editEl, 0)：情境 4 裡插入符原本在 text node 的 offset 5，賦值後
  // 變成 host 的 offset 0，執行完 placeCaretAtEnd() 後是 offset 1（＝該面唯一
  // 子節點之後，selectNodeContents + collapse(false) 的結果）。所以 (d) 不是
  // 「寫完再重新聚焦」—— 焦點沒掉過；它是「寫完把插入符收回結尾」。
  // revertBurstAndEnd() 沒有這一行，因為它接著就 blur()。
  //
  // ⚠ (d) 的安全性【整個建立在「editEl 就是聚焦元素」上，而站點那一行自己看不
  // 出這件事】。哪天非 table 的 burst 讓 editEl 變成聚焦面的祖先（table burst
  // 的 editEl 就是整個 <table>），這三行程式碼一個字都不用改就變成貨真價實的
  // detach 站點、處置也就必須從 (d) 改成 (b)。動 startBurst() 的 editEl 語意、
  // 或讓 handleBurstKeydown() 接受非聚焦的 editEl 時，要回來重判這三列。
  { fn: 'burstUndo()（tableBurstUndo() 的平版雙胞胎）', needle: 'editEl.innerHTML = state;', disposition: 'd',
    why: '(d) —— editEl 是聚焦的 .ed-wys-armed 本身，賦值只換掉它的子樹；probe 情境 1/4 實測賦值前後 activeElement 不變、零 focus 事件、零 /api/render。下一行的 placeCaretAtEnd(editEl) 收的是被塌成 (editEl, 0) 的插入符（該函式沒呼叫 focus()），不是焦點。needle 與 burstRedo() 逐字相同 —— 兩個函式真的共用這一行內容' },
  { fn: 'burstRedo()（tableBurstRedo() 的平版雙胞胎）', needle: 'editEl.innerHTML = state;', disposition: 'd',
    why: '(d) —— 與 burstUndo() 逐行對稱（burst.history.redo() 取代 undo()），同樣寫在聚焦的 editEl 自己身上、同樣接一行 placeCaretAtEnd(editEl)；probe 情境 2 實測賦值前後 activeElement 不變、零 focus 事件、零 /api/render' },
  { fn: 'extractRangeInto()', needle: 'el.appendChild(range.extractContents());', disposition: 'd',
    why: '(d) —— 抽出的是聚焦面的【子樹】，聚焦元素本身沒動。T21 逐一驅動三種 range 形狀（純文字中段、起點落在 <em> 內、起點落在 <a> 內），每一次都在賦值前後各讀一次 document.activeElement 並在 capture 期記 focus/focusin/blur/focusout：三種都是 before=after=P.ed-wys-armed、零 focus 事件。這一列是【本分支新增】的站點，v3.3.0 之前不存在' },
  { fn: 'dropEmptied()', needle: 'x.el.parentNode.removeChild(x.el);', disposition: 'd',
    why: '(d) —— 被移除的是抽取後空掉的行內標記，不是聚焦元素。實測兩種：<em>（起點在 em 內、終點跨出去）與【<a>】（起點在連結【前】的文字、終點停在連結文字結尾 —— 這是唯一能讓 <a> 真的空掉、而 insertNode 又不落在它裡面的形狀）。兩次都是 before=after=P.ed-wys-armed、零 focus 事件。⚠ <a> 是可聚焦元素，所以這一列的安全性【建立在焦點永遠不落在行內元素上】：實測連刻意呼叫 a.focus() 都做不到（contenteditable 的 host 把焦點收走了，activeElement 仍是 P），但哪天焦點真的能落在行內，這一列就要從 (d) 改成 (b)。這一列是【本分支新增】的站點' },
  { fn: 'restoreDiscardedBurst() 的非表格分支', needle: 'd.editEl.innerHTML = typed;', disposition: 'd',
    why: '(d) —— burstUndo() 的第三個雙胞胎（T21 item 1 新增）：d.editEl 就是聚焦的 .ed-wys-armed 本身，賦值只換掉子樹。實測 Escape → Ctrl+Z 這一手勢：before=after=P.ed-wys-armed、零 focus 事件。下一行的 placeCaretAtEnd(d.editEl) 收的一樣是插入符不是焦點' },
  { fn: 'revertBurstAndEnd() 的 innerHTML 寫入（不是它下面那行 blur()）', needle: 'editEl.innerHTML = burst.original;', disposition: 'd',
    why: '(d) —— 這一行跑在同函式的 `currentBurst = null;` 【之前】（T21 item 1 之後的順序是 history.flushTyping() → innerHTML → history.snap() → 存進 discardedBurst → currentBurst = null → ... → blur()；v3.3.0 之前第一步是 history.dispose()，改成保留是因為 Escape 丟掉的字現在要能被下一個 Ctrl+Z 拿回來），所以上面那列 blur() 站點「已先歸零」的理由蓋不到它；它安全的理由不同：editEl 就是聚焦面本身。probe 情境 3 實測 Escape 當下這次賦值零 focusout、磁碟未被寫，該手勢唯一的 blur/focusout 出現在賦值之後、來自那行明寫的 editEl.blur()。這裡沒有 placeCaretAtEnd() —— 它不需要插入符，下一步就是 blur' },
  // ── v3.14.0 T2/T3（Q3：這一版新增、會寫 DOM 的敘述）──────────────────
  { fn: 'splitSurfaceAtCaret()', needle: 'const frag = tail.extractContents();', disposition: 'd',
    why: '(d) —— Enter 中段分割：抽出的是聚焦面（左半）的【子樹】，聚焦元素本身不動；右半是新建的 provisional 段落，焦點隨後才由 armProvisionalSurface() 在 withFocusoutSuppressed() 內移過去（左半那一發 focusout 由 suppressLiFocusout 擋下，burst 由呼叫端自己 endBurstWithoutResolve()）' },
  { fn: 'joinIntoPrevious()', needle: 'else blockEl.parentNode.removeChild(blockEl);', disposition: 'b',
    why: '(b) lexical —— Backspace 合併：移除的是按鍵所在的區塊，但焦點已在同一個 withFocusoutSuppressed() 區間內先移到上一個區塊的接縫，所以這一行 detach 的已不是聚焦元素；那一次移焦的 focusout 由 suppressLiFocusout 擋下，burst 由呼叫端 endBurstWithoutResolve() 結束' },
  { fn: 'deleteAtEnd()', needle: 'next.parentNode.removeChild(next);', disposition: 'none',
    why: 'Delete 合併：移除的是【下一個】區塊（文字已併進聚焦面），從來不是聚焦元素；寫在 withFocusoutSuppressed() 內只是與 Backspace 那支對稱' },
  { fn: 'joinTransientIntoBlock()', needle: "editEl.closest('.ed-block').parentNode.removeChild(editEl.closest('.ed-block'));", disposition: 'b',
    why: '(b) lexical —— R31 Backspace：按鍵所在的區塊併進上方有字的 transient；焦點在同一個 withFocusoutSuppressed() 區間內先移到 transient 的接縫，這一行 detach 的已不是聚焦元素；移焦那一發 focusout 由 suppressLiFocusout 擋下，burst 由呼叫端 endBurstWithoutResolve() 結束' },
  // ── v3.17.0 T2（Q3：這一版新增、會寫 DOM 的敘述）──────────────────────
  { fn: 'writeCodeEditHost()（in-place code edit 的上色／換字）', needle: 's.host.innerHTML = codeEditHostHtml(text, s.lang);', disposition: 'd',
    why: '(d) —— 寫的是聚焦的 <pre> host 自己的子樹，host 本身留在文件裡，沒有聚焦節點被 detach。實測（EC「code-edit: typing re-colours within 300 ms and Esc writes the file」，Chromium + WebKit）：End、Enter（立即重寫）、打字後 300 ms 的上色 tick（再重寫一次）之間，document 上 capture 期的 focusout 計數為 0，activeElement 一直是 host。選取由呼叫端以字元 offset 放回（restoreSelection()）' },
  { fn: 'endCodeEditVisual()', needle: 'host.innerHTML = s.originalHtml;', disposition: 'a',
    why: '(a) —— 結束 in-place code edit：`activeEditor = null`（以及 codeEditState）在拿掉 contenteditable 與這次寫入【之前】，所以拿掉屬性或寫入讓 host 失焦時，focusout 的 code 分支看到 `activeEditor !== s.editor` 而不做事 —— 與 restore()/commit() 同一種「先歸零再寫」樣式（R27 (5)）' },
  // ── v3.17.0 T5（Q3：這一版新增、會寫 DOM 的敘述；R43）──────────────────────
  { fn: 'openDiagramPanel()', needle: 'blockEl.replaceChildren(panel);', disposition: 'none',
    why: '打開圖表面板：寫入前同一個函式已先把焦點從區塊外的元素拿掉（`ae.blur()`）並等它的 resolution（switchAwayFrom()）結束，而圖表區塊裡沒有可聚焦的東西（編輯圖表鈕的 mousedown preventDefault，焦點不會落進圖裡），所以這次換掉子樹時沒有聚焦節點被 detach。Ctrl+S 重開那一路，舊面板已被 render 拿走、焦點在 BODY' },
  { fn: 'endDiagramPanelVisual()', needle: 's.blockEl.innerHTML = s.originalHtml;', disposition: 'a',
    why: '(a) —— 收起圖表面板（Esc、取消路徑、被保留節點）：`activeEditor = null`（以及 diagramPanelState）與 listeners.abort() 都在這次寫入【之前】，所以寫入 detach 聚焦的 textarea 時，面板自己的 focusout 已拆掉、document 的 focusout 沒有分支認得 .ed-diagram-src，不會重入 commit —— 與 restore()/commit() 同一種「先歸零再寫」樣式（R36、R27 (5)）' },
  { fn: 'showDiagramPreview()', needle: 'pv.innerHTML = out.svg;', disposition: 'd',
    why: '(d) —— 寫的是 .ed-diagram-preview 自己的子樹；預覽框（tabindex -1，R36）本身可以是聚焦元素，但它留在文件裡，沒有聚焦節點被 detach。實測（EC「diagram-panel: the preview follows dark mode」，Chromium + WebKit）：焦點放在預覽框上切換主題，Mermaid 重畫寫入新 svg，document 上 capture 期的 focusout 計數為 0，activeElement 一直是預覽框' },
];

let checks = 0;
CENSUS.forEach((row) => {
  const hits = SRC.filter((l) => l.indexOf(row.needle) !== -1).length;
  assert.ok(hits >= 1,
    'census: ' + row.fn + ' 的寫入不見了（needle: ' + row.needle + '）—— ' +
    '若這是刻意移除，請一併從普查表刪除該列並在 commit message 說明。');
  checks++;
});

// 三個不變量，值都是【當下實數】而不是寬鬆下限 —— 這張表唯一的作用就是讓漂移
// 變吵，下限留白等於把漂移吞掉。任何一條紅了，都要先確認新站點的處置再改數字。
assert.strictEqual(CENSUS.filter((r) => r.disposition === 'a').length >= 6, true,
  'census: 處置 (a) 站點數少於 6 —— 原本是 6 個（applyFullRender / applyPatch / ' +
  'restore / commit / openRawViaGutter / revertTableBurstAndEnd；不含 a+c 的 ' +
  'revertBurstAndEnd()）。少了就是有人拿掉了一個「先清 session 再寫 DOM」的站點。');

// (d) 家族（純 d 與 b+d）。2026-09-06 補表補進來的四列就是這四個，數字釘住的是
// 「table 變體有、平版沒有」那個漏法不會再默默發生一次。
// v3.14.0 T2: 7 → 8，加入 splitSurfaceAtCaret() 的 tail.extractContents()。
// v3.17.0 T2: 8 → 9，加入 writeCodeEditHost() 的 host 子樹寫入。
// v3.17.0 T5: 9 → 10，加入 showDiagramPreview() 的預覽子樹寫入。
assert.strictEqual(CENSUS.filter((r) => r.disposition.indexOf('d') !== -1).length, 10,
  'census: (d) 家族應為 10 個站點（burstUndo / burstRedo / revertBurstAndEnd 的 ' +
  'innerHTML 寫入 / handleLiKeydown 空項目 Enter 的 textEl 清空 / extractRangeInto / ' +
  'dropEmptied / restoreDiscardedBurst 的非表格分支 / splitSurfaceAtCaret / writeCodeEditHost / ' +
  'showDiagramPreview）');

// v3.10.0：29 → 27，刪掉的兩個站點是 leaveSourceMode() 的 ta.remove() 與
// enterSourceMode() 的 contentEl.hidden = true（整份原始碼模式移除）。
// v3.14.0 T2/T3：27 → 30，splitSurfaceAtCaret()、joinIntoPrevious()、deleteAtEnd()。
// v3.14.0 T2/T3 fix round 1：30 → 31，joinTransientIntoBlock()（R31）。
// v3.17.0 T2：31 → 33，writeCodeEditHost()（d）與 endCodeEditVisual()（a）（R43）。
// v3.17.0 T5：33 → 36，openDiagramPanel()（none）、endDiagramPanelVisual()（a）、
// showDiagramPreview()（d）（R43）。
assert.strictEqual(CENSUS.length, 36,
  'census: 站點總數應為 36。新增或刪除站點時【一定要】連同這個數字一起改，並在 ' +
  'commit message 說明是哪一個站點 —— 這條斷言存在的唯一理由是讓「表悄悄變短或 ' +
  '變長」變成紅燈。');

console.log('detach-census.test.js OK (' + checks + ' sites)');
