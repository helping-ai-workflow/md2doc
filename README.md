# md2doc

**把 Markdown 轉成一份單檔 HTML 或 PDF：時序圖、狀態圖、方塊圖、公式直接畫好，離線就能看。**

<p align="center">
  <img src="docs/images/readme/reader.jpg" width="820"
       alt="閱讀頁：左邊是搜尋框和目錄，右邊是訊號表和 Graphviz 方塊圖">
</p>
<p align="center"><sub>轉出來的 HTML：左邊目錄跟著閱讀位置走，目前的章節以藍字標出；表格、程式碼、四種圖都排好了。截圖用的是虛構的示範文件。</sub></p>

md2doc 是一個命令列工具（`md2doc`），在哪個資料夾都能用。輸出是**一個檔案**：圖片、字型、畫好的圖表全包在裡面，
寄出去、丟進共用資料夾、斷網打開都一樣。加上 `--edit`，同一份文件可以直接在瀏覽器裡改，存回原本的 `.md`。

目前版本見 [CHANGELOG.md](CHANGELOG.md)。

---

## 它幫你解決什麼

| 麻煩 | md2doc 怎麼處理 |
|---|---|
| 規格書裡的時序圖、狀態圖要另外畫、另外貼 | 在 Markdown 裡寫 `wavedrom`、`mermaid`、`dot` 程式碼區塊，或引用 `.drawio` 檔，轉檔時直接畫進去 |
| 轉出來的 HTML 一寄出去圖就破 | 本機圖片轉成 base64 內嵌，圖表在轉檔時就畫好放進去，打開時不用再畫；不連 CDN、不用裝 Graphviz 或 draw.io |
| 長文件找不到東西 | 側欄目錄跟著閱讀位置展開；全文搜尋會在內文標出每一筆；側欄收起來是一條章節地圖，一樣點了就跳 |
| 圖太小看不清楚 | 點一下圖就全螢幕開啟，可以縮放、平移，還能直接畫圈、畫箭頭做標註 |
| 晚上看白底很刺眼 | 右下角（手機在頂列右邊）的 ☀／☾ 切深色，圖表跟著變深；列印和 PDF 一律淺色 |
| 要截整頁長圖給別人看 | 截圖模式（📷）把目錄和按鈕都藏起來，只留文件本體，捲動截圖工具一段一段拍也不會重複 |
| 改一個字就要開編輯器、再轉一次 | `md2doc --edit`：點哪裡就改哪裡，打「/」插入區塊，波形圖有自己的編輯器，Ctrl+S 存回 `.md`；工具列的「匯出」直接轉 PDF 或 HTML |
| 印出來的 PDF 分不清版本和頁序 | PDF 每頁頁尾印「標題 · v版本」和頁碼，第一頁有可點的目錄，章節標題不會單獨落在頁尾 |
| 編輯器把整份檔案重新排版、diff 一大片 | 只改你動過的那幾行，其他每個位元組都不變 |

---

## 三步開始

**1. 安裝**（需要 **Node.js 22.12 以上**；v3.31.0 起，以前是 18／20）

```bash
node -v                                   # 先確認版本：要 v22.12.0 以上
npm install -g @helping-ai-workflow/md2doc
```

`node -v` 比 v22.12.0 舊時，先升級 Node.js：到 [nodejs.org](https://nodejs.org/) 下載 LTS 版安裝，
或用 nvm：`nvm install 22 && nvm alias default 22`，再重新執行上面的 `npm install -g`。
在舊版 Node.js 上執行 `md2doc` 會直接印出這段說明並結束。**Windows 免安裝版不受影響**：它自帶 Node.js。

第一次安裝會下載 Chromium（約 170 MB），轉檔時畫 Mermaid 圖、轉 PDF、畫 `.drawio` 圖會用到。
還沒有 Node.js，或安裝時出現 `EACCES`，見下方[常見問題](#安裝時出現-eacces-permission-denied)。

**2. 轉檔**

```bash
md2doc spec.md                     # 轉成 HTML 並直接打開
md2doc spec.md --out spec.html     # 寫到指定的檔案
md2doc --pdf spec.md               # 轉成 PDF
```

PDF 的頁尾印文件標題（第一個 `# 標題`）、版本（標題下文件資訊的「版本」）和「頁碼 / 總頁數」；
有三個以上章節標題時，第一頁接著印一頁可點的目錄。PDF 與 HTML 的標題（瀏覽器分頁、PDF 屬性）也是第一個 `# 標題`。

**3. 想改內容就加 `--edit`**

```bash
md2doc --edit spec.md
```

瀏覽器會開一個只有本機連得到的編輯頁，改完按 Ctrl+S 存檔。

---

## Windows 免安裝版（不需要 Node.js）

給沒有裝 Node.js、不用終端機的 Windows 10／11（x64）使用者：在檔案總管裡雙擊 `.md`，
就會在預設瀏覽器打開 md2doc 的編輯頁（同 `md2doc --edit`）。

1. 到 [GitHub Releases](https://github.com/helping-ai-workflow/md2doc/releases) 下載
   `md2doc-win-x64-vX.Y.Z.zip`，解壓到任何你有寫入權限的資料夾（例如 `下載\md2doc\`）。
   不需要安裝程式，也不需要系統管理員權限。
   **解壓比檔案總管的「全部解壓縮」快得多的做法**：在 zip 所在的資料夾開 PowerShell 或命令提示字元，執行
   `tar -xf md2doc-win-x64-vX.Y.Z.zip`（Windows 10 1803 以後與 Windows 11 內建 `tar`），
   或用 7-Zip 解壓。解出來是一個 `md2doc\` 資料夾。
2. 雙擊資料夾裡的 `md2doc.exe`，對話框由上而下列出四個選項，按 **設為 .md 的預設程式**。md2doc 會成為 `.md`／`.markdown`
   的預設程式（之前選過的「一律使用這個應用程式」也會一併清掉），之後雙擊 `.md` 就會用 md2doc 打開。
   只會寫入目前使用者的登錄機碼（HKCU）。對話框會寫出現在雙擊 `.md` 會用哪個程式打開。
3. 想改回別的程式：在 `.md` 上按右鍵 →「開啟檔案」→ 選其他應用程式 → 勾「一律使用這個應用程式」，
   或按 **取消登記**。

- **右鍵選單**（v3.25.0 起）：登記後，在 `.md`／`.markdown` 上按右鍵有 **用 md2doc 開啟**（同雙擊）與
  **用 md2doc 轉成 PDF**（在同一個資料夾寫出同名的 `.pdf`，不開視窗；失敗時跳出對話框，寫明 log 檔位置）。
  預設程式是別的應用程式時也有這兩項。Windows 11 要先按 **顯示其他選項** 才看得到。
  WSL 裡的檔案也可以（PDF 寫回 WSL 裡的同一個資料夾）。

- 第一次執行時 Windows SmartScreen 會跳出警告，見下方「[第一次執行的 SmartScreen 警告](#第一次執行的-smartscreen-警告)」。
- draw.io 圖與 PDF 用 Windows 內建的 Microsoft Edge 繪製，不另外下載 Chromium。
- **WSL 裡的 `.md` 也能直接雙擊開啟、編輯、存檔**（v3.22.0 起）：在檔案總管裡從 `\\wsl.localhost\<發行版>\…`
  （或 `\\wsl$\…`）雙擊即可，同資料夾的圖片、draw.io 檔照常顯示，貼上的圖片存進 WSL 裡的 `assets\`。
  - 存檔保留檔案原本的 Linux 權限、擁有者與換行（LF）。存檔時若檔案已在 WSL 裡被改過（例如在 VS Code 或 vim 另外存了），
    md2doc 會拒絕覆蓋並提示重新載入，不會蓋掉別人的修改。
  - WSL 沒在執行時，第一次開檔會先把發行版啟動，可能要多等幾秒；透過 `\\wsl` 讀寫也比 Windows 磁碟上的檔案慢一些。
  - WSL 裡的**符號連結（symlink）**從 Windows 打不開：md2doc 會跳出「md2doc 無法開啟…」，log 裡寫明原因。請改開它指向的那個檔案。
  - 在 GitHub 的 Windows 機器上用 WSL 1 與 WSL 2 都實測過；你的電腦多半是 WSL 2。
- 每次開檔的紀錄在資料夾裡的 `logs\`（保留最新 20 個、最多 5 MB）；資料夾不能寫入時改寫到
  `%LOCALAPPDATA%\md2doc\logs\`。出錯時的對話框會寫出這次的 log 檔路徑。對話框與網頁介面是中文，log 的內容維持英文（方便回報問題時對照）。
- 登記後，檔案總管裡的 `.md` 檔會顯示 md2doc 的檔案圖示（一張折角的紙，右半邊是藍色內文線，左緣疊著藍色的 M 字底板）。
  `md2doc.exe` 本身的圖示是藍色 M 字底板，後面交織著一個斜的 #。
- 搬移資料夾後，下次開檔會自動把登錄改成新位置；只改路徑，不會把預設程式搶回來。
- **取消登記** 會移除 md2doc 寫入的機碼（右鍵選單的兩項也一併移除），並清空 `.md`／`.markdown` 的預設程式（不管原本指向哪個程式）：
  之後雙擊 `.md`，Windows 會問你要用哪個應用程式打開。其他程式留在「開啟檔案」清單裡的項目不受影響。
- **有新版本時會提醒**（v3.33.0 起）：打開 `.md` 後，編輯頁每天最多一次在背景問 GitHub 最新版本；有新版時工具列下方出現一條橫幅
  「md2doc X 已推出」。**下載新版** 直接下載 zip 並列出換版的三個步驟，**看更新內容** 開更新紀錄，× 今天不再提醒，
  ⋯ 裡可選 **這一版不再提醒** 或 **不再檢查更新**。雙擊 `md2doc.exe` 的對話框也會顯示查到的新版本（多一個 **下載新版**），它自己不連網。
  - 送出的只有一個請求：`GET https://api.github.com/repos/helping-ai-workflow/md2doc/releases/latest`，由編輯頁所在的瀏覽器送出
    （所以走公司的 Proxy 設定），不帶 Cookie、不帶 Referer，只有瀏覽器自動加的 User-Agent、`Origin: http://127.0.0.1:<埠號>`
    與 Edge／Chrome 的 `Sec-CH-UA` 標頭。不送檔名、文件內容或你用的版本號（比對在本機做）。
  - 離線、被公司擋或 GitHub 限流（沒登入時每個對外 IP 每小時 60 次）時什麼都不顯示，隔天再試；限流時照 GitHub 說的時間再等。
  - 上次檢查的時間與你的選擇存在 `%USERPROFILE%\.md2doc\settings.json`（記住主題的同一個檔）。
  - 關掉：橫幅 ⋯ → **不再檢查更新**；要再打開，鍵盤快捷鍵（⌨）視窗底部有目前版本與 **檢查更新** 開關。
    IT 要一次替所有人關：在 md2doc 資料夾放一個名為 `no-update-check` 的空檔案，或設定環境變數 `MD2DOC_NO_UPDATE_CHECK=1`。
    用 npm 安裝的 md2doc 不檢查。
- 更新：下載新版 zip，取代整個資料夾。若把新版解到**另一個**資料夾，雙擊 `.md` 仍會用舊資料夾的 md2doc，
  直到你打開新資料夾的 `md2doc.exe` 按 **設為 .md 的預設程式**；之後才可以刪掉舊資料夾。
  移除：先按 **取消登記**，再刪掉資料夾。
- 整個資料夾約 100 個檔案、解壓後約 110 MB（大部分是內附的 `node.exe`）。第三方套件打包成少數幾個檔案放在 `app\node_modules\`，
  各套件的授權條款集中在 `app\node_modules\THIRD-PARTY-LICENSES.txt`。

### 第一次執行的 SmartScreen 警告

`md2doc.exe` 沒有程式碼簽章，所以從網路下載的版本第一次執行時，Windows 會跳出藍色的
「**Windows 已保護您的電腦**」視窗，發行者寫「未知的發行者」。這是 Windows 對所有沒有簽章的程式的提醒，不是偵測到病毒。

1. 按視窗裡的 **其他資訊**。
2. 按出現的 **仍要執行**。

每解壓一個新版本的資料夾，第一次執行時會再出現一次；之後同一個資料夾不會再問。

想完全不出現：解壓**之前**，在下載的 zip 上按右鍵 →「**內容**」→ 勾選下方的「**解除封鎖**」→ 確定，再解壓。
這會移除 zip 的「從網際網路下載」標記（Mark of the Web），解出來的檔案就不帶這個標記。
只在你確定 zip 是從本專案的 [GitHub Releases](https://github.com/helping-ai-workflow/md2doc/releases) 下載時這樣做。

---

## 介面一覽

<table>
  <tr>
    <td width="50%"><img src="docs/images/readme/search.jpg" alt="搜尋 tx_ready：側欄列出三筆結果，內文與目錄標黃"></td>
    <td width="50%"><img src="docs/images/readme/dark.jpg" alt="深色模式：WaveDrom 時序圖與上色的 Verilog 程式碼"></td>
  </tr>
  <tr>
    <td><sub><b>搜尋。</b>按 Enter 搜尋，結果列出所在章節，內文與目錄標黃，「搜尋結果」旁的上下箭頭跳上一筆、下一筆。</sub></td>
    <td><sub><b>深色模式。</b>時序圖、狀態圖跟著變深；程式碼有語法上色（Verilog、Python、C、Tcl 等），滑過區塊出現複製鍵。</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/images/readme/lightbox.jpg" alt="燈箱：方塊圖放大到 266%，上方是縮放與標註工具列"></td>
  </tr>
  <tr>
    <td colspan="2"><sub><b>點圖放大。</b>Ctrl＋滾輪縮放、拖曳平移；<code>f</code> 手繪、<code>e</code> 橢圓、<code>r</code> 方框、<code>a</code> 箭頭，⧉ 連同標註一起複製成圖片。Esc 關閉。</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/images/readme/phone.jpg" width="250" alt="手機：文件標題、文件資訊與公式">
  <img src="docs/images/readme/phone-toc.jpg" width="250" alt="手機：☰ 打開的目錄抽屜">
</p>
<p align="center"><sub><b>手機。</b>頂列顯示目前章節，☰ 打開目錄，右邊是深淺切換；寬的表格左右捲動時，第一欄固定在左邊。</sub></p>

<p align="center"><img src="docs/images/readme/rail.jpg" width="820" alt="側欄收成左邊一條細軌道，滑鼠移上去列出各章名稱，目前的章節以藍字標出"></p>
<p align="center"><sub><b>收起側欄。</b>按搜尋框旁的收合鈕，側欄縮成一條細軌道，內文變寬。每個章節一個刻度，藍色色帶是目前看得到的範圍；滑鼠移上去列出章名，點一下就跳過去。</sub></p>

- **複製此節**：滑過標題，`#` 右邊出現複製鈕（編輯頁同一個位置）。按一下把這個標題到下一個同層級標題之前的整節複製起來：
  貼到 Word、Outlook 是排好版的內容（圖表轉成圖片），貼到純文字編輯器是這一節的 Markdown。下方提示「已複製 標題（含 n 張圖）」；
  瀏覽器不讓網頁用剪貼簿時會說「無法複製（瀏覽器拒絕存取剪貼簿）」。
- **截圖模式**：滑鼠移到側欄，「目錄」後面出現三個按鈕：全部展開、全部收合、📷 截圖模式（手機版在目錄抽屜裡）。
  進入後目錄、手機頂列、深淺切換鈕都藏起來，內文維持原本的寬度，比內文寬的表格、程式碼、圖表放寬到完整顯示，
  適合用 FireShot 這類捲動截圖工具拍整頁。按 Esc 離開，重新整理也會回到一般畫面。

### 編輯模式（`--edit`）

<p align="center"><img src="docs/images/readme/editor.jpg" width="820" alt="編輯頁：上方工具列，表格的一格正在編輯，選取的文字上方浮出格式工具列"></p>
<p align="center"><sub>點一格就能打字；選取文字浮出 B／I／刪除線／底線／程式碼／連結。存檔旁的 ⤓ 匯出 PDF／HTML；右上角是檔名與存檔狀態（滑過檔名看完整路徑）。</sub></p>

- **點哪裡改哪裡**：段落、標題、清單（包括項目底下的第二段）、表格格子直接打字，看到的是排版後的樣子，不是 Markdown 符號。
- **「/」插入區塊**：在空段落或空白後面打「/」，選單列出標題（1–4）、清單、引用、表格、程式碼、圖片、折疊區塊、
  提示框（備註／提示／重要／警告／注意，即 `> [!NOTE]` 這類寫法）、各種圖表、公式、暫存器欄位（WaveDrom 的 32 位元 `reg`）與 draw.io 圖，接著打字就能篩選。
  「draw.io 圖」會在 `assets/` 建一個新的 `diagram.drawio`（一個方框）並插入它；用 draw.io 打開改完存檔，頁面跟著重畫。
  ＋ 和工具列的「在上方插入」「在下方插入」開的是同一份選單。在段落開頭打 `# `、`- `、`1. `、`> `、三個反引號或 `---`，段落也會直接轉換。
- **區塊左邊的 ⠿ 與 ＋**：⠿ 拖曳排序、上移／下移、建立副本、刪除、改格式，或開「MD 原始碼」直接改這一塊（選單上寫著每一項的快捷鍵）；
  Shift+點選起好幾塊，可以一起複製、剪下。
- **原始碼框**（「MD 原始碼」、含表格或圖表的引用框）：Ctrl+Enter、Esc 或點到別處都是套用，按 ✕ 才是取消。
- **尋找與取代**：Ctrl+F（或工具列「大綱」左邊的 🔍）、Ctrl+H 直接到「取代為」。找的是畫面上看得到的字，
  所以 `` `tx_ready` ``、`**tx_ready**` 都找得到，取代時符號原封不動、連結網址不動；程式碼區塊與圖表原始碼也會被找到、被取代。
  可以只找大小寫相同、只找完整的字。「全部取代」是一步，一次 Ctrl+Z 就全部還原。
- **鍵盤快捷鍵**：不在文字裡時按 `?`，或按工具列最後一顆 ⌨，列出所有快捷鍵。
- **連結**：選起文字按 Ctrl+K（或貼上網址）就變成連結；游標停在連結裡會出現小卡，可以開啟、編輯、移除。
- **邊打邊排版**：打完 `**粗體**`、`*斜體*`、`~~刪除線~~`、`` `程式碼` ``、`[文字](網址)` 的最後一個符號，就直接變成對應的格式（中文前後不必空格），
  接著打的字是一般文字；按一次 Ctrl+Z 退回原本打的符號。選起文字按 Ctrl+E 變成行內程式碼。
- **區塊快捷鍵**：Ctrl+Shift+↑／↓ 把游標所在的區塊往上／往下移一格（和 ⠿ 拖曳相同），Ctrl+D 建立副本，
  Ctrl+Alt+1～4 轉成標題 1～4，Ctrl+Alt+0 轉回文字（macOS 用 ⌘ 代替 Ctrl、⌥ 代替 Alt）。
- **貼上 Markdown 純文字**：從終端機、文字編輯器複製的 Markdown（標題、清單、程式碼區塊、引用、表格）貼上後變成真正的區塊；
  從試算表複製的儲存格（以 Tab 分隔）變成表格。只有一行的文字照舊貼在游標處；Ctrl+Shift+V 一律貼成純文字。
- **表格**：Tab 換格（最後一格按 Tab 加一列）、拖格子選範圍、滑過欄列出現握把，可以插入、刪除、拖曳排序。
- **程式碼、圖表、圖片**：程式碼區塊點了就在原位打字，右上角可以改語言、複製。Graphviz 與 Mermaid 圖按「編輯圖表」，
  一邊改原始碼一邊看預覽（暫存器圖按「MD 原始碼」改原始碼）。圖片上有「替換」「替代文字」「圖說」「刪除」，把新圖片拖到舊圖片上也是替換。
  圖說就是 Markdown 圖片的標題 `![](a.png "圖 1：…")`，在閱讀頁、編輯頁與 PDF 都顯示在圖下方、置中對齊圖片寬度。
- **窄視窗**：視窗放不下整排工具列時，放不下的按鈕收進最右邊的「⋯ 更多」，工具列不必左右捲動；☰ 大綱一定留在列上。600px 以下存檔狀態只剩圖示。
- **存檔是手動的**：Ctrl+S 才寫回檔案；檔案在別處被改了，頁面會自動重新載入，不會蓋掉別人的修改。
  你這裡也有沒儲存的變更時，提示卡給三個選擇：「另存我的版本…」把畫面上的內容存成旁邊的
  `檔名.conflict-YYYYMMDD-HHMM.md`（原檔不動）、「載入新版本」、或「仍要覆寫」（要再按一次確認）。
  存檔先寫暫存檔、確實寫進磁碟（fsync）再換上去，存到一半斷電也不會只剩半個檔案。
  唯讀的檔案不會被存檔蓋掉，提示卡上的「另存新檔…」把畫面上的內容下載成檔案；透過符號連結（symlink）打開的檔案，存回連結指向的那個檔案，連結本身不變；有多個硬連結的檔案，每個名字都看得到新內容。
- **編輯伺服器停了也不會白打**：關掉終端機或 md2doc 意外結束時，頁面馬上顯示「編輯伺服器已停止，變更尚未儲存。」，
  按「下載 .md」把畫面上的內容（包括正在打的那段）存成檔案，不需要伺服器。
- **只有你打開的編輯頁能存檔**：`md2doc --edit` 印出（並自動打開）的網址帶著這次啟動才有的密鑰（`?t=…`），
  瀏覽器打開後換成 cookie，網址列只剩 `/edit/0`。同一台電腦上的其他程式或網頁不知道這個密鑰，無法讀取或存檔。
  文件裡寫的 HTML（`<script>`、`onerror` 之類）在編輯頁**不會執行**，`wavedrom` 區塊也只當資料讀、不當程式執行。
- **不是 UTF-8 的檔案（例如 Big5）不會被直接編輯**：編輯頁不打開它、也絕不寫入，避免中文字在存檔時被換成亂碼。
  看得出是 Big5 時，按「轉成 UTF-8 並開啟（原檔另存 .bak）」：原檔逐位元組複製成 `檔名.bak`（已有就用 `.bak2`…），
  檔案轉成 UTF-8 後直接進編輯頁。轉 HTML／PDF 仍然可以，但會印一行 `[WARN] … is not UTF-8 text`。
- **目錄跟著編輯更新**：新增或改名的標題馬上出現在側欄目錄與搜尋裡；點目錄跳到標題時，標題停在工具列下方，游標留在原處。
- **匯出**：存檔旁的 ⤓ 打開選單：「匯出 PDF」「匯出 HTML（單一檔案）」寫到 `.md` 所在的資料夾（`spec.md` → `spec.pdf`／`spec.html`，同名檔案會被覆蓋），
  「列印…」等於 Ctrl+P。匯出的是畫面上的內容，還沒存檔的修改也會匯出，但不會替你存檔。完成後底部通知可以「開啟」檔案或「開啟資料夾」。
  找不到 Edge／Chrome 時改匯出 HTML 再用瀏覽器列印；PDF 正被閱讀器開著時先關掉再「重試」；資料夾不能寫入時可以「改存到暫存資料夾」。
  在編輯頁按 Ctrl+P 印出來的跟截圖模式一樣，只有文件內容。
- **截圖模式**：和閱讀頁同一個位置：滑鼠移到側欄，「目錄」後面的 📷（窄視窗先按工具列的 ☰ 打開目錄抽屜）。工具列、⠿ ＋、側欄、深淺切換鈕都藏起來，只留內容，這時候文件不會被改到。按 Esc 回到原本的游標與捲動位置。
- **重新編號標題**：插入一節之後，在任一個標題的 ⠿ 選「重新編號標題」，提示會先說要改幾個標題（例如 `3.2 → 3.3`），
  按「重新編號」才寫入。只動開頭是編號（`1.`、`1.2`、`1.2.3`）的標題，依文件順序與層級重編（H2 是 `n`、H3 是 `n.m`、H4 是 `n.m.k`），
  H1 與沒有編號的標題不動。全部改動是一步，Ctrl+Z（或提示上的「復原」）一次還原。
- **引用與提示框直接打字**：點框裡任何地方游標就在那裡，Enter 開新的一段、Shift+Enter 換行，
  在開頭按 Backspace 把它變回一般段落；標題列（例如「備註」）不能打字。⠿ 轉換成可以在引用、五種提示框與文字之間互換。
  框裡的**清單**和框外一樣：Enter 新增一項、Tab／Shift+Tab 縮排／退縮排、在項目開頭按 Backspace，巢狀的先退一層，最上層的變成框內的一般段落（和框外一樣）；
  空項目按 Enter 變成框內的一般段落，在這個空段落再按一次 Enter 就跳到框外。框裡的**程式碼區塊**點了和框外一樣原處編輯
  （語言選單、Tab 縮排、Ctrl+Z），存回時每行自動加 `> `。清單符號（`-`、`*`、`1.`、`1)`）與縮排照檔案原本的寫法。
  框裡的**待辦清單**和框外一樣：點方框打勾或取消（一個復原步驟），在待辦項目按 Enter 新增一個未勾選的項目；項目之間空一行的清單也照樣原處編輯。
  框裡的**巢狀引用**（`> >`，一般引用或提示框裡都可以，層數不限）也直接打字，和閱讀頁一樣只畫一條灰線：
  在內層最後一個空段落按 Enter 退回外一層，退到最外層再按一次就跳到框外（和清單一樣兩步）；在內層第一段開頭按 Backspace
  把它變成外一層的段落；在段落開頭打 `> `（大於號加空白）就往內一層。內層裡的清單、待辦、程式碼和外層一樣編輯，存回時照檔案原本的 `> >` 或 `>>` 寫法。
  框裡有表格、圖表時才改用 MD 原始碼，原始碼框會寫明原因。
- **公式**：段落裡的 `$…$` 是一個小方塊，段落照常打字，游標會跳過它，Backspace 整個刪掉。點公式，它下方開一個小框改 LaTeX，
  公式邊打邊更新；打錯時保留上一個正確的畫面，下面顯示紅字。Enter、Esc 或點外面完成，框留空就刪掉這個公式。
  緊貼著公式打英文或數字時，存檔會在那一邊補一個空格（中文和全形標點不用，`為$W$是` 照打的存）。
  `$$ … $$` 公式區塊點了，在公式下方打開它的 LaTeX，同樣邊打邊更新；Esc、Ctrl+Enter 或點外面完成，`$$` 那兩行照原樣保留。
- **文件資訊、註腳**：檔案開頭的 front matter 在編輯頁是一張「文件資訊」卡片，標題、版本、作者等每個值點了直接改：
  Enter 或 Tab 存下並跳到下一格，Shift+Tab 回上一格，Esc 放棄這一格的修改，點外面也會存下。只改那一行，需要時自動加引號，
  其他行（註解、清單）原封不動；清單這類好幾行的值點了開原始碼框。「＋ 新增欄位」在卡片多一列，先打欄位名稱、Tab 再打值
  （名稱留空離開就不加）；滑到某一列，列尾的 × 刪掉這一列。都可以 Ctrl+Z 復原。
  段落裡的註腳編號照常打字前後，存檔寫回原本的 `[^id]`；文件裡的註腳說明在原處直接改文字，編號不會被改到，
  Enter 不會拆出新段落（說明有好幾行時仍用原始碼改）。這幾種都還可以從 ⠿ 的「MD 原始碼」改原文。
- **記得深淺模式**：編輯頁選的深色或淺色存在 `~/.md2doc/settings.json`，下次 `md2doc --edit` 打開就是同一個（可以用環境變數 `MD2DOC_CONFIG_DIR` 改放別處）。

<p align="center"><img src="docs/images/readme/wave-editor.jpg" width="820" alt="波形編輯器：上方電位工具列，下方是 WaveDrom 畫的 5 條訊號與關聯線"></p>
<p align="center"><sub><b>波形編輯器。</b>滑過時序圖按「編輯波形」打開。畫布就是輸出的那張圖：點一拍改電位、按住拖曳塗一段、拖圓點拉關聯線，? 看全部快捷鍵。</sub></p>

---

## 圖表與公式怎麼寫

````markdown
```wavedrom
{ "signal": [ { "name": "clk", "wave": "p...." }, { "name": "req", "wave": "01.0." } ] }
```

```mermaid
stateDiagram-v2
  IDLE --> BUSY: start
```

```dot
digraph G { cpu -> bus -> uart }
```

![系統架構](arch.drawio)        <!-- #Flow 選分頁名稱，#2 選第 2 頁 -->

$$ f_{baud} = \frac{f_{clk}}{16 (div + 1)} $$
````

四種圖都在轉檔時就畫好，HTML 裡不帶繪圖引擎，圖再多的文件打開也不會卡：WaveDrom 直接在 Node 裡畫；
Mermaid 用 Chromium 畫，淺色、深色各一份，切換深淺只是換一張圖；Graphviz 與 draw.io 也在轉檔時畫好。

沒有 Chromium 時，Mermaid 改在讀者打開頁面時才畫（引擎會放進 HTML），轉檔時印出 `[WARN] mermaid not pre-rendered`。
WaveDrom 不需要 Chromium，只有寫法 md2doc 讀不懂時才改在瀏覽器裡畫。編輯模式（`--edit`）照舊在瀏覽器裡即時畫。

本機圖片（`![](assets/x.png)`、`<img>`、`<picture>`）以 `.md` 所在的資料夾為準，轉檔時內嵌；絕對路徑與 `file:///…` 網址也一樣。
網址圖片（`https://…`、`http://…`）照原網址顯示，閱讀頁、編輯頁與 PDF 都一樣，看的電腦要連得到那個網址。
一段只有一張圖、而且圖有標題（`![方塊圖](block.png "圖 1：頂層方塊圖")`）時，標題就是圖說，顯示在圖下方。
`<details><summary>…</summary>…</details>` 折疊區塊在 PDF 與列印時一律展開。

行內公式寫 `$…$`。`$` 外側要接空格、行首行尾、標點，或中日韓文字與全形標點，所以 `寬度$W$為`、`$x$的值` 不用加空格也是公式；
`$5 和 $6 元`、`價格$5和$6元` 這類金額照字面顯示，要寫字面上的 `$` 時用 `\$`。
GitHub 網頁上的預覽不一定把緊貼中文的 `$…$` 畫成公式（md2doc 的閱讀頁、PDF、編輯頁都會）。

### 文件資訊、提示框與註腳

````markdown
---
title: UART 規格書
version: 0.3
author: 王小明
status: 草稿
date: 2026-12-16
---
# UART 設計規格書

> [!NOTE]
> 所有介面都在 `clk_mac` 時脈域。

交握在 valid 與 ready 同時為 1 的那一拍完成[^hs]。

[^hs]: 與 AXI4-Stream 相同。
````

- **front matter**：檔案第一行開始的 `---` … `---` 區塊，在閱讀頁、PDF 變成第一個 H1 下面的「文件資訊」表
  （`version`／`author`／`status`／`date` 顯示成 版本／作者／狀態／日期，其他鍵照寫，依檔案順序），不再畫成一條線加一段文字，也不會跑進目錄。
  只讀簡單的 `key: value`（可加引號）；巢狀的內容照原樣顯示在那一列。`title` 不列在表裡：文件沒有 H1 時拿來當頁面標題，有 H1 就不用。標題下方直接寫 `**版本:** 0.3` 這種粗體行也一樣會排成這張表。
- **提示框**：引用的第一行寫 `[!NOTE]`、`[!TIP]`、`[!IMPORTANT]`、`[!WARNING]` 或 `[!CAUTION]`，
  顯示成有色條、底色、圖示與中文標題（備註、提示、重要、警告、注意）的框，深色模式跟著變深。
- **註腳**：內文寫 `[^id]`，任何地方寫 `[^id]: 說明`（後面縮排的行算同一則）。依第一次出現的順序編成 [1]、[2]，
  說明集中列在文件最後的「註腳」，↩ 跳回原文；沒有定義的 `[^id]` 照字面顯示。

---

## 常用參數

| 參數 | 作用 |
|---|---|
| `--out <path>` | 輸出到指定的檔案或資料夾（`./build/`）；副檔名 `.pdf` 就轉 PDF。指定後不自動打開，要打開再加 `--open` |
| `--pdf`、`--html` | 選輸出格式，兩個都加就兩種都轉 |
| `--edit [--port <n>]` | 在瀏覽器裡編輯，可以一次開多個檔案 |
| `--new <file.md>` | 用設計規格書範本建一個新檔（修訂紀錄、概述、名詞定義、介面訊號、功能描述、時序、暫存器、驗證計畫、待決事項，日期填今天），接著用編輯模式打開；檔案已存在時拒絕，不會覆蓋 |
| `--bake-svg` | 圖表平常就在轉檔時畫好，用不到這個參數。只有某張圖退回在瀏覽器裡畫時（見[圖表與公式怎麼寫](#圖表與公式怎麼寫)），用 Chromium 把它也畫成 SVG，輸出不帶任何圖表 JavaScript；只對 HTML 有效，需要 Chromium |
| `--lang <tag>` | 指定 `<html lang>`；不指定時依內容自動判斷（`zh-Hant`、`ja`、`ko`、`en`） |
| `--quiet` | 不印進度 |

`md2doc *.md --out ./build/` 一次轉整個資料夾。完整說明：`md2doc --help`。

---

## 常見問題

### 安裝時出現 `EACCES: permission denied`

系統的 Node.js 裝在 root 的目錄底下。**不要**用 `sudo npm install -g`（Chromium 會以 root 下載，之後執行會壞），改用 [nvm](https://github.com/nvm-sh/nvm) 裝 Node.js：

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/master/install.sh | bash
source ~/.zshrc              # 或 ~/.bashrc
nvm install --lts
npm install -g @helping-ai-workflow/md2doc
```

### 安裝時出現 `Failed to set up chrome`

之前的安裝留下下載到一半的 Chromium。刪掉 `~/.cache/puppeteer` 再裝一次：

```bash
rm -rf ~/.cache/puppeteer && npm install -g @helping-ai-workflow/md2doc
```

### 編輯模式會不會把我的格式改掉？

不會。只有你按 Enter、或離開時有改過的區塊會重寫；其他行（包含對齊用的空白、行尾空白、檔尾換行）一個位元組都不動。
你改過的表格會存成最精簡的寫法（`| a | b |`、`|---|`）。

### 轉檔時 stderr 出現 `data labels are wider than their segments`？

WaveDrom 圖裡有資料標籤比它那一段還寬。訊息會說最寬的是哪一個，以及 `config.hscale` 要設多少才放得下；輸出照常產生，exit code 仍是 0。

### 文件裡的 HTML 安全嗎？

Markdown 裡的 HTML 會原樣放進轉出的 HTML（這是 Markdown 的規則，很多文件靠它排版），所以**閱讀頁**（`md2doc foo.md` 轉出的 `.html`）
會執行文件裡的 `<script>`、`onerror` 等，跟打開一個網頁一樣。只轉換、分享你信任的文件。
**編輯頁**（`--edit`）不同：它能存檔，所以文件裡的任何腳本都不會執行（見[編輯模式](#編輯模式--edit)）。

### 轉 PDF 時出現 `PDF export needs a browser and none could be started`

PDF 要用 Chromium（或 Chrome、Edge）來印。裝 Google Chrome 或 Chromium，再把環境變數 `PUPPETEER_EXECUTABLE_PATH` 設成它的執行檔；
或執行 `npx puppeteer browsers install chrome`。Windows 可以直接指向內建的 Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）；
Windows 免安裝版會自己找 Edge，不用設定。

md2doc 啟動 Chromium（PDF、Mermaid、draw.io）時開著 Chromium 的沙箱。以 root 執行，或 Linux 不允許沙箱（Ubuntu 23.10 以後的預設、許多容器）時，
才自動改成不用沙箱；設 `MD2DOC_NO_SANDBOX=1` 可以強制不用。

### 從 md2html／md2pdf（v1.x）升級

`md2html foo.md` 改成 `md2doc foo.md`，`md2pdf foo.md` 改成 `md2doc --pdf foo.md`。
以前輸出會寫在原始檔旁邊，現在預設寫到暫存資料夾；要寫在固定的地方就加 `--out ./build/`。

---

## 開發者資訊

<details>
<summary><b>目錄、測試、截圖</b></summary>

| 路徑 | 內容 |
|---|---|
| `bin/md2doc.js` | 命令列入口 |
| `lib/md2doc.js` | 轉檔主程式（閱讀頁的 HTML、CSS、JavaScript 都在這裡） |
| `lib/editor/` | `--edit` 的本機伺服器與編輯器 |
| `lib/theme/` | 深色模式的配色表與切換 |
| `vendor/drawio/` | 內附的 draw.io viewer（Apache-2.0） |
| `test/` | 測試 |

```bash
npm test                 # 轉檔與編輯器的測試
npm run test:parallel    # 同一批測試，兩個長的編輯器套件各開一個行程並行
npm run test:browser     # 在 Chromium 與 WebKit 實際點過閱讀頁和編輯頁
                         # （第一次先跑 npx playwright install chromium webkit）
                         # 點擊檢查預設每個 CPU 核心一個行程並行，最多 4 個（MD2DOC_WORKERS 可改）
node docs/readme/shots.js   # 重新產生 README 的截圖（用 docs/readme/demo.md）
```

貢獻規則與發版流程見 [CLAUDE.md](CLAUDE.md)。

</details>

---

## 授權

md2doc 本身是 **MIT**，見 [`LICENSE`](LICENSE)。

npm 套件裡另外附了一個第三方檔案：`vendor/drawio/viewer-static.min.js`（draw.io／diagrams.net viewer v31.3.2），授權是 **Apache License 2.0**，
授權全文與 NOTICE 在 [`vendor/drawio/`](vendor/drawio/)。要做授權掃描，從 [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) 開始看。
