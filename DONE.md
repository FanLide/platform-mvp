# DONE — platform-mvp P2-1 flake 定位（2026-12-05）

## 做了什麼

- 核實 11-11 P2-1 與 11-27 不同斷言失敗記錄，整理 DB / server / cookie jar 隔離模型。
- 以 `/tmp/platform-mvp-p21-matrix-20261205.sh` 串行執行兩輪 30 次單檔 + 5 次全量矩陣；第二輪開啟 CSRF 診斷。
- `lib/csrf.js` 只在 403 拒絕且 `CSRF_DEBUG=1` 時記錄 token 是否存在、長度、比對布林值、path 與時間；不記錄 token 明文，預設無輸出、HTTP 行為不變。
- 完整報告：`docs/status/platform-mvp-flake-p21-20261205.md`。

## 矩陣與結論

- 基線：單檔 30/30 全綠（每次 42 tests / 14 suites）；全量 5/5 全綠（每次 51 tests / 18 suites）。
- `CSRF_DEBUG=1`：單檔 30/30、全量 5/5 全綠；35 行診斷全部來自預期的「無 CSRF token → 403」。
- 最終 `npm test`：**51 pass / 0 fail / 18 suites**，6603.77 ms。
- **本輪未復現，根因未定位；沒有修 flake。** (a) 待診斷日誌捕捉；(b) 同步落盤與 email / invite 碰撞機制排除；(c) 目前五檔無共享資源競爭；(d) 舊 401 / 404 不能歸入同一 CSRF 根因。

## 衛生

- 未改依賴、lockfile、`data/`、`.env`、生產路由或其他生產行為。
- 既有 Hero 測試共留下 71 個上傳檔，全部移到各矩陣 `/tmp/.../upload-residue/`；`public/uploads/` 最後只有 `.gitkeep`。
- 未合併、未 push、未部署、未探測公網。

## 待用戶決定

1. 是否保留診斷並等待下一次 403，以日誌判定缺 cookie / 缺 token / token 不符。
2. 是否另開一輪追 11-27 的 401 / 404；需要對應路由的 request / response 記錄，現有證據不足。
3. 是否另開最小測試清理修正，處理 Hero happy-path 上傳殘檔；本輪未擴大範圍。
