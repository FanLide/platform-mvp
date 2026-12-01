# 章節 Markdown 消毒（P1-2）內容相容性盤點報告

- **日期**：2026-12-01
- **分支**：`muse/overnight-platform-mvp-20261201`
- **範圍**：僅做全倉渲染面盤點、信任邊界分析、合法內容構造盤點與現況刻畫測試（**零生產碼改動、零新依賴安裝**）
- **相關依賴現況**：根 `package.json` 安裝 `marked ^12.0.2`（實裝 `12.0.2`）、`easymde ^2.21.0`（實裝 `2.21.0`）；根 `package.json` 與 `web/package.json` **均無** `sanitize-html`、`dompurify`、`xss` 或任何 HTML 消毒庫，也未設置 `Content-Security-Policy`（CSP）標頭。

---

## 一、渲染點全量盤點（伺服端＋客戶端）

全倉 grep `marked`、`innerHTML`、`outerHTML`、`insertAdjacentHTML`、`document.write`、`renderPreview`、`textHtml`、`audioTranscriptHtml`、`set:html`、`<%-`、`EasyMDE` 的核實結果如下：

### 1.1 Markdown → HTML 渲染點（共 6 處，4 處伺服端＋2 處客戶端）

| # | 端 | 產生 HTML 處（檔案：行號） | 輸出匯入點（檔案：行號） | 消毒／轉義現況 | 風險評估 |
|---|---|---|---|---|---|
| 1 | 伺服端（Express） | `server.js:852`：`marked.parse(resolvedText.text)` 產生 `textHtml` | `views/chapter.ejs:44,98`：`<div id="reader-text" ...><%- readerHtml %></div>` | **未消毒、未轉義**（EJS `<%-` 直出） | **高（Stored XSS）** |
| 2 | 伺服端（Express 有聲跟讀） | `services/audio-timeline.js:43-53`：`renderMarkdownWithBlocks` 自訂 `renderer.paragraph` 加 `data-audio-block`，經 `server.js:858-859` 產生 `audioTranscriptHtml` | `views/chapter.ejs:44,98`：同上 `<%- readerHtml %>`（時間軸有效時優先於 `textHtml`） | **未消毒、未轉義**（`marked.parse(..., { renderer })` 照常透傳 raw HTML 與 `javascript:` URL） | **高（Stored XSS）** |
| 3 | 伺服端（Astro，**生產 `/chapter/*` 實際入口**） | `web/src/lib/data.ts:188-190`：`renderMarkdown(md)` 透過根 `node_modules/marked` 呼叫 `marked.parse(md)`；呼叫方 `web/src/pages/chapter/[id].astro:37` | `web/src/pages/chapter/[id].astro:43,81`：`<section ... set:html={readerHtml}></section>` | **未消毒、未轉義**（Astro `set:html` 直出） | **高（Stored XSS；`Caddyfile:25-26` 在全棧部署中將 `/chapter/*` 反向代理至 Astro `:4321`，只修 Express 會漏掉生產主流量！）** |
| 4 | 伺服端（Astro 有聲跟讀） | `web/src/lib/data.ts:197-199`：`renderMarkdownWithAudioBlocks(md)` 委託 `services/audio-timeline.js:43-53`；呼叫方 `web/src/pages/chapter/[id].astro:41` | `web/src/pages/chapter/[id].astro:43,81`：同上 `set:html={readerHtml}` | **未消毒、未轉義** | **高（Stored XSS）** |
| 5 | 客戶端（EasyMDE 編輯器預覽） | `public/app.js:188-216`：`new EasyMDE({ renderingConfig: { singleLineBreaks: false, codeSyntaxHighlighting: false }, toolbar: [..., 'preview', 'side-by-side', ...] })` | `node_modules/easymde/dist/easymde.min.js` 內建 `previewRender` → `i.innerHTML = t`；掛載於 `views/partials/multilingual-textareas.ejs:25` 的 `textarea.markdown-editor`（被 5 個後台／作者頁引用：`views/admin/chapter-new.ejs:16`、`views/admin/chapter-edit.ejs:16`、`views/author/chapter-new.ejs:12`、`views/author/chapter-edit.ejs:13`、`views/author/revision-new.ejs:14`） | **未消毒**。核實 EasyMDE `2.21.0` 原始碼：其 `markdown()` 呼叫內建 `marked.parse()` 後僅在配置 `renderingConfig.sanitizerFunction` 時執行消毒，目前 `public/app.js:199-202` **未配置該函數** | **高（後台／作者預覽 XSS；管理員打開作者章節點預覽／分屏即在管理員會話內執行 JS）** |
| 6 | 客戶端（無 EasyMDE 降級預覽） | `public/app.js:234-251`：`renderPreview(src)`（僅當 `window.EasyMDE` 不存在時啟用）；`public/app.js:221-226` 工具列 HTML | `public/app.js:267,273`：`preview.innerHTML = renderPreview(textarea.value \|\| '')`；`public/app.js:221`：`wrap.innerHTML = ... __i18n.t(...)` | **已轉義**。`renderPreview` 在任何正則替換前先呼叫 `escapeHtml(src)`（`public/app.js:234-240`）轉義 `& < > " '`，且不解析連結／圖片；工具列文案來自伺服端 `window.__I18N__` | **低（目前安全，不屬於 XSS 漏洞，但屬降級路徑，後續若擴充支援連結／圖片須同步注意）** |

### 1.2 其他非轉義模板插值與相關頁抽查（確認不在本次 XSS 範圍）

- `views/chapter.ejs:69` 與 `web/src/pages/chapter/[id].astro:78`：`<script type="application/json" data-audio-timeline>` 輸出 `audioTimeline.cues`，已做 `.replace(/</g, '\\u003c')`，防 `</script>` 閉合注入。
- `views/index.ejs:70-72`：Hero 文案 JSON 同樣已做 `.replace(/</g, '\\u003c')`。
- `views/admin/revisions.ejs:33`：改稿審核頁的正文預覽使用 `<pre><%= (p.text || '').slice(0, 1000) %></pre>`（EJS 自動轉義，安全）。
- `views/author/audio-timeline.ejs:43`：時間軸編輯頁的段落文字使用 `<p><%= block.text %></p>`（EJS 自動轉義，安全）。
- `views/partials/multilingual-textareas.ejs:25`：`<textarea ...><%= _texts[l] || '' %></textarea>`（EJS 自動轉義，初始載入不會衝出 `</textarea>`）。
- 讀者評價（`POST /work/:id/review`，`server.js:1470`）：`views/work.ejs:131` 使用 `<%= r.body %>`、`web/src/pages/work/[slug].astro:113` 使用 `{r.body}`，皆為純文字自動轉義，**不經過** `marked.parse`。
- 其餘 `<%-` 均為 `include(...)`、寫死的 CSS 漸層陣列（`views/index.ejs:123,137,156`、`views/work.ejs:10`）或伺服端 i18n 字典字串（`views/partials/header.ejs:42`、`views/creator-apply.ejs:61,159`、`views/author/audio-timeline.ejs:103,122`、`views/profile.ejs:368-369`）。

---

## 二、信任邊界分析（為何仍屬 P1）

### 2.1 誰能寫入章節正文（`variants.text` / `variants.texts`）

所有寫入路徑均呼叫 `textBodyFromRequest(req.body, ...)`（`server.js:222-233`），僅做 `.trim()` 原樣落庫：

| 寫入路由（`server.js` 行號） | 權限中間件 | 誰能觸發 | 是否經過管理員審核後才公開 |
|---|---|---|---|
| `POST /author/work/:id/chapter`（`server.js:1667-1727`） | `auth.requireApprovedAuthor`（`lib/auth.js:82-86`）＋`authorOwnsWork`＋`canAuthorUploadNovel` | 任何經 `/creator/apply`（`server.js:1300`）申請並獲批的 `novel`/`both` 作者（及 admin） | **視作品狀態而定**：`server.js:1677` 允許 `draft`、`pending_review`、`serializing`、`completed`。**作品一旦進入 `serializing` / `completed`，作者新增章節直接公開上線、完全不經管理員審核！** |
| `POST /author/chapter/:id/edit`（`server.js:1837-1961`） | `auth.requireApprovedAuthor`＋`authorOwnsWork`＋`canAuthorUploadNovel` | 同上 | 草稿／待審直接寫入；已發布作品則轉為 `contentRevisions` 待審（`server.js:1880-1923`） |
| `POST /author/chapter/:id/revision`（`server.js:1986-2046`） | 同上 | 同上 | 寫入 `contentRevisions`，須管理員呼叫 `POST /admin/revisions/:id/approve`（`server.js:2281-2308`）才替換線上正文 |
| `POST /admin/work/:id/chapter`（`server.js:2476-2516`） | `auth.requireAdmin`（`lib/auth.js:78-81`） | 僅管理員（及 `scripts/seed-story.mjs` 腳本） | 直接上線 |
| `POST /admin/chapter/:id/edit`（`server.js:2536-2579`） | `auth.requireAdmin` | 僅管理員 | 直接上線 |

### 2.2 風險定級結論：**確認為 P1，非「僅管理員可寫」的內部信任邊界**

1. **寫入方包含外部註冊用戶轉化來的作者帳號**：普通註冊用戶透過 `/creator/apply` 獲批後即為 `approved` 作者（並非平台運維／管理員），可自行寫入章節 Markdown。
2. **已過審作品的新章節直通公網**：作者首部作品過審變為 `serializing` 後，後續透過 `POST /author/work/:id/chapter` 發布的新章節無需審核即對全站讀者（包含管理員）公開渲染。
3. **審核／編輯流程存在「作者 → 管理員」提權鏈**：
   - `lib/auth.js:24-29` 的 `session` cookie 雖設了 `httpOnly: true`，但 `lib/csrf.js:7-12` 的 `csrf` cookie 為 `httpOnly: false`（雙提交 Cookie 模式，前端需讀取）。
   - 全站無 CSP。一旦惡意作者在章節中嵌入 `<img src=x onerror="...">` 或 `<script>`：
     - 管理員瀏覽已發布章節（Express 或 Astro），或在 `/admin/chapter/:id/edit` 點擊 EasyMDE 預覽／分屏按鈕，或在全棧部署下從 `/admin/content-review`（`views/admin/content-review.ejs:27`）點擊待審章節連結進入 Astro `/chapter/:id`（註：Astro `web/src/pages/chapter/[id].astro:10-19` 未檢查 `isPublicWork`/`isPublicChapter`，會直接渲染 `pending_review` 章節！）——JS 即在管理員同源上下文執行。
     - 腳本可從 `document.cookie` 讀取 `csrf` token，攜帶同源 `session` cookie 發起 `POST /admin/users/:id/role`（`server.js:2085`）將攻擊者帳號直接提權為 `admin`。
4. **讀者評論不進同一路徑**：讀者評論（`POST /work/:id/review`）以純文字轉義輸出，目前無 XSS；本次 P1-2 的核心攻擊面集中在「章節正文 Markdown 渲染（4 處 SSR＋1 處 EasyMDE 預覽）」。

---

## 三、真實內容與合法構造盤點

### 3.1 資料來源說明

- 本工作樹內 **`data/db.json` 不存在**（亦未碰觸主倉或外部故事目錄）。
- 因此本次內容構造盤點以倉庫內全部既有內容來源為準：
  1. 內建種子資料：`lib/db.js:244-276`（示範作品 `w_honnoji` 的 3 個章節 `c_prologue`、`c_ch1`、`c_ch2`）；
  2. 批量入庫與配圖管線：`scripts/seed-story.mjs`、`scripts/lib/parser-md.mjs`、`scripts/lib/illustrate.mjs:169`、`scripts/manifests/*.json`；
  3. 有聲跟讀服務與既有測試：`services/audio-timeline.js:43-53`、`tests/audio-timeline.test.js:22`、`tests/mvp.test.js:1011-1012`；
  4. 編輯器工具列與閱讀器 CSS：`public/app.js:203-209`（EasyMDE）、`public/app.js:221-251`（降級編輯器）、`public/styles.css:1486-1586`、`web/src/pages/chapter/[id].astro:198-202`。

### 3.2 合法構造清單與消毒處置決策

| 構造類別 | Markdown／HTML 範例 | 來源依據 | 消毒後處置 |
|---|---|---|---|
| 段落與換行 | `<p>`、`<br>` | `lib/db.js:249,260,271` 全部種子章；`public/styles.css:1494` | **必須保留** |
| 有聲跟讀段落塊 | `<p data-audio-block="a1b2c3d4e5f6">`（含重複段 `-2` 後綴） | `services/audio-timeline.js:47-51`、`public/app.js:117-125`、`web/src/pages/chapter/[id].astro:131-135,201`、`public/styles.css:1578-1586` | **必須保留**（僅限 `<p>` 上的 `data-audio-block`，否則有聲跟讀高亮與捲動完全失效） |
| 引用塊 | `> ...` → `<blockquote>` | `lib/db.js:249`（`c_prologue` 首段）、EasyMDE `'quote'`、`public/styles.css:1495`、`[id].astro:199` | **必須保留** |
| 標題 | `#`–`######` → `<h1>`–`<h6>` | `scripts/lib/parser-md.mjs`（切章後正文可含子標題 `##`/`###`）、EasyMDE `'heading'` | **必須保留**（建議保留 `h1`–`h6`，或至少 `h2`–`h6`＋`h1`） |
| 行內強調與刪節 | `**粗**`、`*斜*`、`~~刪~~` → `<strong>`、`<em>`、`<del>`、`<s>` | `tests/audio-timeline.test.js:22`、EasyMDE `'bold'`/`'italic'`、`marked` 預設 GFM | **必須保留** |
| 分隔線 | `---` → `<hr>` | EasyMDE `'horizontal-rule'`、降級工具列 `public/app.js:225` | **必須保留** |
| 有序／無序列表 | `- ` / `1. ` → `<ul>`、`<ol>`、`<li>` | EasyMDE `'unordered-list'`/`'ordered-list'` | **必須保留** |
| 連結 | `[text](url "title")` → `<a href="..." title="...">` | EasyMDE `'link'` | **必須保留**，但嚴格限制 `href` 協議為 `https:`、`http:`、`mailto:` 或站內相對路徑（`/`、`#`）；建議統一附加 `rel="noopener noreferrer"` |
| 行內插圖 | `![](https://...)` / `![alt](/uploads/...)` → `<img src="..." alt="..." title="...">` | `scripts/lib/illustrate.mjs:169`（`--illustrate` 自動寫入 `![](${url})`）、EasyMDE `'image'` | **必須保留**，但嚴格限制 `src` 協議為 `https:`、`http:` 或相對路徑 `/`（禁止 `javascript:`、`data:`、`vbscript:`） |
| GFM 表格 | `<table>`、`<thead>`、`<tbody>`、`<tr>`、`<th>`、`<td>` | EasyMDE `'table'`、`marked` 預設 GFM | **必須保留**（允許 `th`/`td` 上安全的 `align` 屬性，如 `left`/`center`/`right`） |
| 行內程式碼與程式碼塊 | `` `code` `` / ```` ``` ```` → `<code>`、`<pre>` | `marked` 預設語法（科普／化學題材可能用到分子式或短註記） | **必須保留**（不保留任意 `class`，或僅允許 `/^language-[a-z0-9-]+$/i`） |
| 日文振假名／上下標（行內 HTML） | `<ruby>`、`<rt>`、`<rp>`、`<sup>`、`<sub>` | 目前種子檔**未使用**，但平台含日語小說（`lang: 'ja'`）且上述標籤無腳本面 | **可選保留**（建議列入白名單，零安全風險且利於日文小說排版；待用戶確認） |
| 任意行內原始 HTML（`<div>`、`<span>`、`<style>`、`style=` 屬性、HTML 註解） | `<div style="...">`、`<!-- ... -->` | 種子檔與編輯器工具列均**未使用** | **可去掉**（strip 標籤或屬性，防止 CSS 覆蓋／UI 釣魚／mXSS） |
| 危險標籤與屬性 | `<script>`、`<iframe>`、`<object>`、`<embed>`、`<svg>`、`<math>`、`<form>`、`<input>`、`<button>`、`on*`、`javascript:`、`data:` | 攻擊向量 | **必須 strip** |

---

## 四、XSS 概念驗證證據（自動化現況刻畫測試）

- **測試檔案**：`tests/markdown-sanitize-inventory.test.js`
- **測試規模**：2 個 suite、共 **12 個用例**（均直接 `require('marked')` 與 `require('../services/audio-timeline')`，純記憶體執行、零磁碟寫入）：
  - **組 1（6 個用例）：惡意構造透傳現況刻畫**（驗證 `marked.parse` 與 `renderMarkdownWithBlocks` 目前均原樣透傳）：
    1. `<script>alert(1)</script>`
    2. `onerror` 事件處理器（獨立 `<img src=x onerror=alert(1)>` 與段落內聯）
    3. `javascript:` 偽協議連結、大小寫混淆 `JaVaScRiPt:` 與 `![x](javascript:alert(1))`
    4. `<iframe src="https://evil.example/phish"></iframe>`
    5. `<svg onload="alert(1)">` 與 `<details open ontoggle="alert(1)">`
    6. 原始 HTML `<a href="javascript:alert(1)" onclick="alert(2)">` 連同 `data-audio-block` 一併透傳
  - **組 2（6 個用例）：合法內容渲染基線**（驗證消毒落地後不得破壞的輸出）：
    7. 段落、多語言文字與 `lib/db.js` 種子章 `c_prologue` 風格引用塊
    8. 標題（`h2`/`h3`）、粗體、斜體、刪除線、分隔線
    9. 無序列表、有序列表與引用
    10. 安全連結（站內 `/work/honnoji` 與 `https://`）與章節插圖（`scripts/lib/illustrate.mjs` 風格 `![](https://...)` 及 `/uploads/...`）
    11. GFM 表格與行內／區塊程式碼
    12. `renderMarkdownWithBlocks` 注入穩定 `data-audio-block` 且保留段內粗斜體、連結與圖片

> **重要提醒（給後續實施者）**：組 1 的 6 個用例為**現況刻畫測試（Characterization Tests）**，目前以「斷言仍原樣透傳」來讓測試全綠並留下 P1-2 實證。當下一輪正式引入消毒方案時，**組 1 變紅是預期結果**，應將組 1 改寫為「斷言惡意標籤／屬性／協議已被移除」的防回歸測試；同時組 2 的 6 個基線用例必須保持全綠。

---

## 五、推薦 Allowlist 規範

### 5.1 允許的標籤

- **核心必留**：`p`, `br`, `hr`, `blockquote`, `h1`, `h2`, `h3`, `h4`, `h5`, `h6`, `strong`, `b`, `em`, `i`, `del`, `s`, `ul`, `ol`, `li`, `a`, `img`, `table`, `thead`, `tbody`, `tfoot`, `tr`, `th`, `td`, `pre`, `code`
- **建議附帶（日／中文小說排版安全標籤）**：`ruby`, `rt`, `rp`, `sup`, `sub`

### 5.2 允許的屬性與協議規則

| 標籤 | 允許屬性 | 限制／轉換建議 |
|---|---|---|
| `p` | `data-audio-block` | 僅在有聲跟讀渲染路徑允許，且值建議校驗符合 `/^[a-f0-9]{12}(?:-\d+)?$/`（或僅由 `renderMarkdownWithBlocks` 在消毒後注入／加白） |
| `a` | `href`, `title`, `target`, `rel` | `href` 僅允許 `http:`, `https:`, `mailto:` 及相對路徑；若保留 `target="_blank"` 或外鏈，統一強制補 `rel="noopener noreferrer"` |
| `img` | `src`, `alt`, `title` | `src` 僅允許 `http:`, `https:` 及相對路徑（禁 `data:`、`javascript:`、`vbscript:`） |
| `th`, `td` | `align` | 僅允許 `left`, `center`, `right`（GFM 表格對齊） |
| `ol` | `start` | 支援非 1 起始的有序列表 |
| `code` | `class`（可選） | 若未來啟用語法高亮，僅允許 `/^language-[a-z0-9-]+$/i` |

### 5.3 必須移除的項目

- 所有腳本與嵌入容器：`script`, `iframe`, `frame`, `frameset`, `object`, `embed`, `applet`, `svg`, `math`, `style`, `link`, `meta`, `base`, `noscript`, `template`
- 所有表單與互動元素：`form`, `input`, `button`, `textarea`, `select`, `option`, `details`（或至少剝除所有事件屬性）
- 所有內聯事件屬性（`on*`）、`style`、`srcdoc`、`formaction`、`xlink:href`
- 所有非白名單 URL scheme：`javascript:`, `vbscript:`, `data:`（含大小寫混淆、前導空白／控制字元、HTML 實體編碼繞過）

---

## 六、消毒庫選項比較（僅建議、本次不安裝）

| 面向 | 方案 A：`sanitize-html`（**推薦主選**） | 方案 B：`dompurify` + `jsdom`（或 `isomorphic-dompurify`） | 方案 C：`xss`（`js-xss`） |
|---|---|---|---|
| 核心機制 | 基於 `htmlparser2` 的純 JS 串流解析器＋嚴格白名單 | 在完整 DOM 實作（`jsdom`）中執行 `DOMPurify` | 輕量 HTML tokenizer＋白名單 |
| 安裝體積與依賴 | **中輕**（約 ~2-3 MB，純 JS，無原生編譯，依賴 `htmlparser2`/`postcss` 等） | **極重**（`jsdom` 拉入 ~30-40 MB 依賴，冷啟動與記憶體開銷較大，影響 Fly.io 小規格實例） | **最輕**（< 500 KB，零複雜依賴） |
| CommonJS / Astro 相容 | 根倉庫為 `"type": "commonjs"`，直接 `require('sanitize-html')`；Astro `web/src/lib/data.ts` 透過 `createRequire` 複用根服務，零相容問題 | `isomorphic-dompurify` 在 Node 25 + CJS/ESM 混用與 `jsdom` 新版（ESM-only 趨勢）上容易遇到 `ERR_REQUIRE_ESM` 摩擦 | CJS 友好 |
| Allowlist 精細度 | **極佳**：原生支援按標籤限定屬性（`allowedAttributes: { p: ['data-audio-block'], a: ['href', 'title', 'rel'], img: ['src', 'alt', 'title'] }`）、`allowedSchemesByTag`、`allowProtocolRelative: false`、`transformTags`（統一補 `rel="noopener noreferrer"` 與校驗 `data-audio-block` 格式） | 佳（`ALLOWED_TAGS` / `ALLOWED_ATTR` 屬全域設定，需靠 `uponSanitizeAttribute` hook 才可精準限制 `data-audio-block` 只允許出現在 `<p>`） | 中（URL 協議繞過邊界與 mXSS 防護弱於前兩者） |
| 維護與安全口碑 | 持續維護、Express/Node 伺服端消毒事實標準 | `DOMPurify` 本身安全口碑極高（特別是防瀏覽器 mXSS），但伺服端綁定 `jsdom` 成本高 | 維護節奏較慢，不建議作為面對不可信作者輸入的唯一防線 |
| 客戶端 EasyMDE 預覽配合 | `sanitize-html` 偏重伺服端；客戶端 EasyMDE 可單獨引入瀏覽器版 `dompurify`（`~20 KB` gzipped，靜態 vendor 掛載如 `/vendor/dompurify/purify.min.js`，直接接入 `renderingConfig.sanitizerFunction`） | 瀏覽器端直接共用同版 `DOMPurify`（單一語意） | 不建議 |

### 推薦落地組合

- **伺服端（Express + Astro 共享）**：推薦 **`sanitize-html`**，抽出單一純函數模組（例如 `services/markdown.js` 匯出 `renderSafeMarkdown` 與供 `services/audio-timeline.js` 共用的 `sanitizeChapterHtml`）。體積小、CJS 零阻力、對 `p[data-audio-block]` 與協議白名單控制最精準。
- **客戶端（EasyMDE 預覽）**：
  - **選項 1（推薦）**：同步掛載輕量瀏覽器版 `dompurify`（如 `/vendor/dompurify/purify.min.js`）並在 `public/app.js:199-202` 的 `renderingConfig.sanitizerFunction` 呼叫 `DOMPurify.sanitize(html, { ... })`，與伺服端白名單對齊。
  - **選項 2（零前端依賴替代）**：若不想多加一個前端依賴，可在伺服端新增認證預覽端點（例如 `POST /api/markdown/preview`）複用伺服端消毒函數，由 EasyMDE `previewRender` 非同步呼叫，徹底保證前後端渲染與消毒規則 100% 一致。

---

## 七、下一步實施時的相容性與架構風險清單

1. **雙渲染堆疊（Express + Astro）必須共用單一出口**：
   - 生產環境經 `Caddyfile:25-26` 把 `/chapter/*` 導向 Astro（`web/src/pages/chapter/[id].astro`），開發與部分整合測試走 Express（`server.js:852`）。
   - 實施時必須將消毒包進共享的 `services/` 模組（`server.js`、`services/audio-timeline.js`、`web/src/lib/data.ts` 全部呼叫該模組），避免遺漏 Astro 端。
2. **`data-audio-block` 屬性保留與順序問題**：
   - `services/audio-timeline.js:47-51` 是在 `marked.Renderer#paragraph` 中輸出 `<p data-audio-block="${block.blockId}">${html}</p>`。
   - **務必在白名單中允許 `p` 的 `data-audio-block`**，否則 `public/app.js:117-125` 與 `web/src/pages/chapter/[id].astro:131-135` 找不到段落節點，有聲跟讀功能會靜默失效（`tests/audio-timeline.test.js` 和 `tests/mvp.test.js:1012` 會直接抓到）。
   - 同時應在 `transformTags` 中校驗 `data-audio-block` 僅匹配 `/^[a-f0-9]{12}(?:-\d+)?$/`，或只對 `renderer.paragraph` 內部已消毒的 HTML 加上系統生成的 `data-audio-block`，避免作者手寫偽造 `data-audio-block` 干擾跟讀定位。
3. **`scripts/lib/illustrate.mjs` 自動插入的 Markdown 圖片**：
   - `--illustrate` 模式以 `![](https://...)` 寫入 R2 圖片 URL；若白名單誤刪 `img` 或 `src`，插圖會整批消失。
   - 同時應保留站內相對路徑 `/uploads/...`（本機上傳配圖兼容），並禁止 `data:` 與 `javascript:`。
4. **EasyMDE 預覽的權限提權面**：
   - 若只消毒伺服端、不處理 `public/app.js:192-210` 的 EasyMDE 預覽，管理員在 `/admin/chapter/:id/edit` 點預覽時仍會中作者寫入的 XSS。**強烈建議與伺服端同批處理**。
5. **順帶發現的相鄰安全缺口（建議另立案，不混入 P1-2 消毒 PR）**：
   - `web/src/pages/chapter/[id].astro:10-19` 未像 Express（`server.js:829,831`）那樣驗證 `isPublicChapter(chapter)` 與 `isPublicWork(work)`，導致全棧模式下知曉章節 ID 即可訪問 `draft`／`pending_review`／`hidden` 章節。
   - 全站尚未配置基礎 CSP header（即使先做 `script-src` 之外的 `object-src 'none'; base-uri 'self'` 也能提供縱深防禦）。
