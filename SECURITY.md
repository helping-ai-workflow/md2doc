# 安全問題

**請不要開公開的 issue。** 到 [Security → Report a vulnerability](https://github.com/helping-ai-workflow/md2doc/security/advisories/new)
不公開回報，只有維護者看得到。需要 GitHub 帳號。

請寫下：

- md2doc 的版本（`md2doc --version`）與作業系統；
- 重現的步驟，附上最小的 Markdown 或圖檔；
- 可能造成的影響。

只有最新版會修正；較舊的版本請先更新。修好後會發行新版，並在 `CHANGELOG.md` 說明。

## 使用時要知道的事

md2doc 會照原樣保留文件裡的 HTML，包括 `<script>`。來路不明的 Markdown，轉成 HTML 打開前請先看過內容。
