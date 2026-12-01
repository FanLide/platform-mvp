# DONE — 2026-12-01 platform-mvp 章節 Markdown 消毒（P1-2）內容相容性盤點

## 做了什麼

本輪嚴格遵守「零生產碼改動、零新依賴安裝」紅線，完成了 P1-2 前半步的內容相容性盤點與自動化現況刻畫：

1. **全倉渲染點與信任邊界盤點**：核實了 Express、Astro、有聲跟讀、EasyMDE 及降級預覽共 6 處 Markdown→HTML 路徑與全部章節寫入路由，形成詳細報告 [`docs/status/markdown-sanitize-inventory-20261201.md`](docs/status/markdown-sanitize-inventory-20261201.md)。
   - **關鍵補充發現 1**：除 `server.js:852` 與 `services/audio-timeline.js:52` 外，Astro 端 `web/src/lib/data.ts:188-190,197-199` → `web/src/pages/chapter/[id].astro:81`（`set:html`）同樣未消毒直出 Markdown，且 `Caddyfile:25-26` 在全棧部署中將 `/chapter/*` 流量路由至 Astro，後續修復必須共用單一消毒出口。
   - **關鍵補充發現 2**：`public/app.js:239-251` 的降級 `renderPreview` 實作其實先呼叫了 `escapeHtml(src)`（目前安全），真正有 XSS 風險的是 `public/app.js:188-216` 的 **EasyMDE 2.21.0 內建預覽／分屏**（未設定 `renderingConfig.sanitizerFunction`，直接將 `marked` 產出寫入 `innerHTML`）。
   - **信任邊界**：確認為 P1——經 `/creator/apply` 獲批的外部作者可在已發布作品下直接新增公開章節（`POST /author/work/:id/chapter` 無需再審），且 `csrf` cookie 非 `httpOnly`，惡意作者可透過讀者頁或管理員後台 EasyMDE 預覽觸發同源 XSS 進而提權。
2. **真實內容與合法構造盤點**：工作樹中無 `data/db.json`，以 `lib/db.js` 種子章、`scripts/seed-story.mjs`＋`scripts/lib/illustrate.mjs`、EasyMDE 工具列、有聲跟讀服務及 CSS 樣式為準，逐項標註消毒後必須保留（含 `<p data-audio-block>`、`<blockquote>`、`<img>`、GFM 表格等）與必須 strip 的構造。
3. **新增現況刻畫測試**：新增 [`tests/markdown-sanitize-inventory.test.js`](tests/markdown-sanitize-inventory.test.js)（12 個純單元測試，零磁碟寫入）：
   - 6 個惡意構造現況刻畫用例（明確斷言 `<script>`、`onerror`、`javascript:`、`<iframe>`、`<svg onload>`、`<a onclick>` 目前原樣透傳，作為 P1-2 實證；後續上線消毒時須反轉斷言）。
   - 6 個合法內容基線用例（確保後續消毒不破壞既有章節排版、插圖與有聲跟讀 `data-audio-block`）。

## 測試結果

- 單獨執行新測試 `node --test tests/markdown-sanitize-inventory.test.js`：**12/12 全綠**。
- 全量執行 `npm test`：**63/63 全綠**（原 51 ＋ 新增 12）。
- 生產碼（`server.js`、`services/*`、`public/*`、`views/*`、`package.json`、`package-lock.json`）**零改動**；`git diff --check` 乾淨。

## 結論

- P1-2 風險明確成立且影響面比原先預期更廣：須同時覆蓋 **Express SSR、Astro SSR、有聲跟讀 `renderMarkdownWithBlocks`、以及後台／作者 EasyMDE 預覽**。
- 推薦技術路線：伺服端引入 `sanitize-html`（透過共享模組 `services/markdown.js` 同時服務 Express、Astro 與 `audio-timeline`），客戶端 EasyMDE 預覽搭配瀏覽器版 `DOMPurify`（或改走伺服端預覽端點），並嚴格保留 `p[data-audio-block]` 與安全 URL scheme 白名單。

## 待用戶決定事項

1. **消毒庫拍板**：確認伺服端採用 `sanitize-html`（推薦），以及客戶端 EasyMDE 預覽傾向「引入輕量前端 `DOMPurify` vendor 檔接入 `sanitizerFunction`」還是「改走伺服端 `POST /api/markdown/preview` 端點」？
2. **日文振假名等行內安全標籤**：是否將 `<ruby>`、`<rt>`、`<rp>`、`<sup>`、`<sub>` 列入初始白名單（目前種子未用，但平台含日文小說且零腳本風險）？
3. **順帶發現的 Astro 權限檢查缺口**：`web/src/pages/chapter/[id].astro:10-19` 目前未校驗 `isPublicWork`/`isPublicChapter`，是否另開獨立卡片一併修補？
