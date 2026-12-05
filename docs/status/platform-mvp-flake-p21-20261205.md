# platform-mvp P2-1 flake 定位報告（2026-12-05）

- 分支：`muse/overnight-platform-mvp-20261205`
- 基線 HEAD：`2a25c9caab7c6a3d6f3e56f912a3904ea5b9e6a2`
- 環境：Node.js `v25.6.1`、npm `11.9.0`、supertest `7.2.2`
- 範圍：定位與診斷；未修 flake、未升級依賴、未改 `server.js` / `services/*` / `public/*` / `views/*` / package manifests。

## 1. 結論

**本輪未復現，根因未定位。** 兩輪有效矩陣合計：

- `tests/mvp.test.js`：60 次，每次均 42 pass / 0 fail / 14 suites。
- 全量 `npm test`：10 次，每次均 51 pass / 0 fail / 18 suites。
- 合計 3,030 個 test pass、0 個隨機失敗。
- 最終另跑一次未開診斷的 `npm test`：51 pass / 0 fail / 18 suites，6603.77 ms，無 `[csrf-debug]` 輸出。

因此不能把 11-11 的 403 或 11-27 的不同斷言失敗硬歸因於 CSRF cookie 競態。本輪唯一程式改動是 `lib/csrf.js:47-61` 的拒絕分支診斷；預設關閉，通過與拒絕的 HTTP 行為不變。

## 2. 隔離模型

### 2.1 單檔 `mvp.test.js`

- `tests/mvp.test.js:7` 在載入 `server` 前設定 `TEST_DB_FILE=/tmp/platform-mvp-test-<Date.now()>.json`；`lib/db.js:5-10` 優先使用此檔，不讀寫倉庫 `data/db.json`，也不使用 Postgres。
- 同檔 42 個測試共享一個 app module、一個 Node 進程與上述暫存 DB。`node:test` 的 `describe` / `it` 未啟用內部 concurrency，測試按順序 await；`after` 於結束清理暫存 DB。
- `server.js:2651-2664` 只在直接執行 `server.js` 時綁定 `PORT`。Supertest 載入 app 時使用 ephemeral server；`tests/mvp.test.js:559-574` 的腳本登入案例明確使用 `app.listen(0)` 並在 `finally` 關閉。沒有固定 port 競爭。
- `freshAgent()`（`tests/mvp.test.js:27-39`）每次建立獨立 `request.agent(app)` cookie jar，依序 `await GET /` → `await POST /register`。不同 agent 不共享 jar；檔內共享的是 DB，不是 cookie jar。
- 邀請碼案例（`tests/mvp.test.js:739-755`）不用 agent：先 await `GET /register?invite=...`，從完整回應的 `set-cookie` 取值，再在下一個 await POST 明確送同一個 Cookie 與 `_csrf`。
- 本輪未設 `DATA_DIR`，所以 DB 在 `/tmp`，上傳仍在 `public/uploads/`（`server.js:57-62`）。

### 2.2 全量 `npm test`

`package.json` 的命令是 `node --test tests/*.test.js`。Node CLI 預設可平行執行測試檔；本輪保留此行為，但每個矩陣命令之間嚴格串行。

目前五個測試檔中，只有 `mvp.test.js` 載入 server、使用 DB 或實際上傳。`audio-language.test.js`、`audio-timeline.test.js`、`work-localization.test.js` 是純模組測試；`media-storage.test.js` 只在子進程產生 R2 簽名 URL，不載入 server、不共享 DB / port / 上傳目錄。故目前沒有第二個測試檔會寫 `mvp.test.js` 的 DB 或上傳目錄。

## 3. 重跑方法與原始記錄

- 迴圈腳本（工作樹外）：`/tmp/platform-mvp-p21-matrix-20261205.sh`
- 基線記錄：`/tmp/platform-mvp-p21-valid-baseline-20261205/`
- 診斷記錄：`/tmp/platform-mvp-p21-csrf-debug-20261205/`
- 每次完整 TAP 輸出：`logs/<phase>-<run>.log`
- 每次 exit / tests / suites / pass / fail / runner duration / wall duration：`summary.tsv`
- 每次上傳殘檔清單：`logs/<phase>-<run>-uploads.txt`

腳本先串行跑 30 次 `node --test tests/mvp.test.js`，再串行跑 5 次 `npm test`。第二輪以 `CSRF_DEBUG=1` 執行同一腳本。

### 彙總

| 輪次 | 階段 | 次數 | 每次 tests / suites | pass 總計 | fail 總計 | wall ms min / avg / max |
|---|---|---:|---:|---:|---:|---:|
| 預設關閉 | mvp | 30 | 42 / 14 | 1260 | 0 | 6747 / 6777.7 / 6864 |
| 預設關閉 | full | 5 | 51 / 18 | 255 | 0 | 6957 / 6976.8 / 7015 |
| `CSRF_DEBUG=1` | mvp | 30 | 42 / 14 | 1260 | 0 | 6739 / 6770.3 / 6929 |
| `CSRF_DEBUG=1` | full | 5 | 51 / 18 | 255 | 0 | 6952 / 6968.8 / 6996 |

### 診斷輪逐次數據

下表 `duration` 是 Node TAP 的 `duration_ms`，`wall` 是腳本量測的整個命令耗時；每次 exit 均為 0。

| 階段 | 次 | tests | suites | pass | fail | duration ms | wall ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| mvp | 1 | 42 | 14 | 42 | 0 | 6620.96 | 6761 |
| mvp | 2 | 42 | 14 | 42 | 0 | 6620.07 | 6762 |
| mvp | 3 | 42 | 14 | 42 | 0 | 6622.82 | 6764 |
| mvp | 4 | 42 | 14 | 42 | 0 | 6609.74 | 6752 |
| mvp | 5 | 42 | 14 | 42 | 0 | 6617.28 | 6758 |
| mvp | 6 | 42 | 14 | 42 | 0 | 6611.69 | 6754 |
| mvp | 7 | 42 | 14 | 42 | 0 | 6657.16 | 6799 |
| mvp | 8 | 42 | 14 | 42 | 0 | 6619.71 | 6761 |
| mvp | 9 | 42 | 14 | 42 | 0 | 6616.17 | 6756 |
| mvp | 10 | 42 | 14 | 42 | 0 | 6632.48 | 6774 |
| mvp | 11 | 42 | 14 | 42 | 0 | 6620.35 | 6761 |
| mvp | 12 | 42 | 14 | 42 | 0 | 6605.05 | 6747 |
| mvp | 13 | 42 | 14 | 42 | 0 | 6788.70 | 6929 |
| mvp | 14 | 42 | 14 | 42 | 0 | 6621.42 | 6765 |
| mvp | 15 | 42 | 14 | 42 | 0 | 6625.70 | 6770 |
| mvp | 16 | 42 | 14 | 42 | 0 | 6632.48 | 6777 |
| mvp | 17 | 42 | 14 | 42 | 0 | 6636.43 | 6778 |
| mvp | 18 | 42 | 14 | 42 | 0 | 6631.21 | 6773 |
| mvp | 19 | 42 | 14 | 42 | 0 | 6686.02 | 6824 |
| mvp | 20 | 42 | 14 | 42 | 0 | 6618.19 | 6758 |
| mvp | 21 | 42 | 14 | 42 | 0 | 6598.85 | 6739 |
| mvp | 22 | 42 | 14 | 42 | 0 | 6603.42 | 6740 |
| mvp | 23 | 42 | 14 | 42 | 0 | 6616.64 | 6760 |
| mvp | 24 | 42 | 14 | 42 | 0 | 6631.67 | 6770 |
| mvp | 25 | 42 | 14 | 42 | 0 | 6612.46 | 6756 |
| mvp | 26 | 42 | 14 | 42 | 0 | 6632.69 | 6774 |
| mvp | 27 | 42 | 14 | 42 | 0 | 6618.39 | 6760 |
| mvp | 28 | 42 | 14 | 42 | 0 | 6606.21 | 6747 |
| mvp | 29 | 42 | 14 | 42 | 0 | 6639.86 | 6780 |
| mvp | 30 | 42 | 14 | 42 | 0 | 6620.84 | 6761 |
| full | 1 | 51 | 18 | 51 | 0 | 6620.30 | 6956 |
| full | 2 | 51 | 18 | 51 | 0 | 6658.86 | 6996 |
| full | 3 | 51 | 18 | 51 | 0 | 6632.58 | 6975 |
| full | 4 | 51 | 18 | 51 | 0 | 6630.26 | 6965 |
| full | 5 | 51 | 18 | 51 | 0 | 6613.35 | 6952 |

基線輪 35 次同級逐次數據完整保存在其 `summary.tsv`，結果同樣全部全綠。

## 4. 失敗記錄與環境前置

有效矩陣 **0 次失敗**，所以沒有失敗測試名、斷言、status 或 body 可補錄。

首次嘗試曾因工作樹尚未安裝依賴，30 次單檔與 5 次全量全部在載入階段以 `Cannot find module 'supertest'` 結束，未執行測試。原始記錄保存在 `/tmp/platform-mvp-p21-baseline-20261205/`；這 35 次是環境錯誤，**不計入上述 flake 樣本**。依現有 lockfile 執行 `npm ci` 後才取得有效矩陣；package manifests 無 diff。

## 5. CSRF 診斷

`lib/csrf.js:47-61` 只在即將回 403 且 `CSRF_DEBUG=1` 時輸出一行 JSON：時間戳、method、path、cookie / body token / header token 是否存在與字串長度、body / header 比對布林值。**不輸出任何 token 明文或 cookie 值。**

使用方式：

```bash
CSRF_DEBUG=1 node --test tests/mvp.test.js 2>&1 | tee /tmp/mvp-csrf-debug.log
CSRF_DEBUG=1 npm test 2>&1 | tee /tmp/full-csrf-debug.log
# 重現本輪 30+5 串行矩陣（若 /tmp 腳本仍存在）：
CSRF_DEBUG=1 /tmp/platform-mvp-p21-matrix-20261205.sh /tmp/platform-mvp-p21-next
```

本輪診斷矩陣共 35 行，全部只來自預期失敗案例「無 CSRF token → 403」：path 均為 `/login`，cookie / body / header 均不存在，兩個 match 均為 false。範例：

```json
{"method":"POST","path":"/login","cookiePresent":false,"cookieLength":null,"bodyTokenPresent":false,"bodyTokenLength":null,"headerTokenPresent":false,"headerTokenLength":null,"bodyMatches":false,"headerMatches":false}
```

未來命中方式：每次 run 正常應只有上述一行；若出現第二行、其他 path，或同一失敗 TAP 附近出現非預期 `[csrf-debug]`，即捕捉到 CSRF 拒絕。`cookiePresent=false` 指向 cookie jar / Cookie header；雙方長度均為 64 但 match=false 指向新舊 token 不一致；body token 不存在則檢查表單組裝或 parser。若 flake 是 401 / 404 且沒有該行，就不是此 CSRF 拒絕分支，需另加對應路由的請求層診斷。

補充核實：目前 HEAD 的 token 比對原本是直接 `===`；`timingSafeEqual` 存在於 11-11 舊分支而非目前 HEAD。本輪保留目前比對語義，只把結果命名供日誌使用。

## 6. 假設覆核

| 假設 | 判定 | 證據與限制 |
|---|---|---|
| (a) CSRF cookie 簽發與 POST 競態 | **待證** | 所有相關請求都 await，邀請案例還明確帶 Cookie 與 `_csrf`，`freshAgent` 也無平行請求；靜態路徑未見「回應未完成就 POST」窗口。但 70 次有效 run 未復現，不能排除罕見 agent / supertest 時序。新日誌可在下次 403 區分缺 cookie、缺 token、token 不符。 |
| (b) 共享 db / server 狀態、未落盤、email / inviteCode 碰撞 | **排除所述落盤與碰撞機制；共享狀態風險待證** | JSON `db.write` 是同步 `writeFileSync`（`lib/db.js:43-66`），單檔測試串行，沒有未 await 的 DB 寫入。每次 run 用新 DB；`freshAgent` email 有遞增序号，其他 email 前綴不同，邀請碼由隨機 id 生成且 `ensureInviteCode` 檢查重複。測試確實共享可變 DB，但本輪無狀態污染失敗證據。 |
| (c) `node --test` 檔案平行造成 port / db / upload 競爭 | **排除目前五檔的共享資源競爭** | CLI 檔案平行確實存在，但只有 `mvp.test.js` 使用 server / DB / upload；其他四檔不碰這些資源。Supertest 與明確 listener 都用 ephemeral port。故「檔案平行」成立，「目前因此競爭同一資源」不成立。 |
| (d) 11-27 不同斷言與 (a)–(c) 同根 | **待證，不可合併為單一 CSRF 根因** | 舊報告記錄 403、404、401 且路由不同；目前及 11-27 分支的 `server.js` / `lib` / `services` 均無 401 產生分支。403 可能來自 CSRF，404 可能涉及狀態，401 不能由此 app 的這些路徑直接解釋。缺少當時完整 TAP / response 記錄，無法判定是否同根。 |

## 7. 上傳殘檔與範圍外發現

既有 Hero happy-path 每次留下一個 `*_platform-mvp-hero-test.png`。基線 35 個、診斷矩陣 35 個、最終全量 1 個，全部**移動而非刪除**到：

- `/tmp/platform-mvp-p21-valid-baseline-20261205/upload-residue/`
- `/tmp/platform-mvp-p21-csrf-debug-20261205/upload-residue/`
- `/tmp/platform-mvp-p21-final-upload-residue-20261205/`

最後 `public/uploads/` 無 `.gitkeep` 以外殘檔。這是確定的測試清理問題，但沒有證據連到 P2-1；依本輪範圍未改測試或生產碼修它。

## 8. 下一步與待決事項

1. 保留門控日誌，在下一次 403 flake 時用 §5 欄位分類；目前不應宣稱已修或已定位。
2. 若要追 11-27 的 401 / 404，需要另一輪針對實際失敗路由保存 request / response 診斷；CSRF 日誌本身無法解釋這兩類狀態。
3. Hero 上傳清理可另開最小測試修正；本輪未自行擴大範圍。
