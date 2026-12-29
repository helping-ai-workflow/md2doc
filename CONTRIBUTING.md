# 參與 md2doc

**回報問題或提出需求**：[開一個 issue](https://github.com/helping-ai-workflow/md2doc/issues/new/choose)，選對應的表單。
安全問題請看 [SECURITY.md](SECURITY.md)，不要開公開的 issue。

## 改程式

1. 需要 Node.js 22.12 以上。取得原始碼後執行 `npm install`。
2. 畫面、選單或文字會變的修改，先開 issue 談好樣子再動手。
3. 每個修改附一個檢查：修改前失敗、修改後通過。
4. 使用者看得到的變化，在 `CHANGELOG.md` 寫一行；`README.md` 有提到的地方一起改。
5. 送出前在乾淨的工作目錄依序執行：

   ```bash
   npm run test:parallel
   npx playwright install chromium webkit   # 第一次才需要
   npm run test:browser
   ```

6. 送 pull request 到 `main`。檢查 `test` 與 `click` 都通過才會合併。版本號與發行由維護者處理。

程式的位置見 [README 的開發者資訊](README.md#開發者資訊)，細部規則見 [CLAUDE.md](CLAUDE.md)。
只改 `README.md`、`CLAUDE.md` 或 `docs/` 時，不必跑測試。

md2doc 採用 [MIT 授權](LICENSE)，送出的修改也以同樣的授權提供。
