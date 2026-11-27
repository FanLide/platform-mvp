# DONE — platform-mvp 上传错误路径测试（multer 2.x 升级前置安全网）

- 日期：2026-11-27（夜间轮换）
- 分支：`muse/overnight-platform-mvp-20261127`（基线 main `2a25c9c`）
- 工作树：`/Volumes/ServerSSD/Development/worktrees/platform-mvp-multer-tests-20261127`

## 做了什么

给 platform-mvp 的 **12 条 multer 上传路由**补上一张「上传错误路径」安全网，为将来的 multer 1.4.5-lts.2 → 2.x 升级兜底。
**没有升级 multer，没有动任何依赖或 lockfile。**

新增文件：

- `tests/multer-error-paths.test.js` —— 90 个 test / 17 个 suite
- `docs/status/platform-mvp-multer-error-tests-2026-11-27.md` —— 完整报告

改动文件：

- `server.js` —— 3 处、共 +48/-3 行的**最小**生产码修正（见下）

## 测试数字

| | tests | suites | pass | fail |
|---|---|---|---|---|
| 基线（改前，`main` = `2a25c9c`） | 51 | 18 | 51 | 0 |
| 改后 | **141** | **35** | **141** | **0** |
| 新测试文件单跑 | 90 | 17 | 90 | 0 |

- `npm test` 全量连跑 3 次：141/141 全绿
- 另做 25 次连续采样：24 次全绿，1 次出现 1 个失败（见「待用户决定」第 5 条）
- 新测试文件单跑 20 次：90/90 全绿
- **反向验证**：撤掉 `server.js` 改动后，同一份新测试 **61/90 失败** → 测试确实咬住了 bug

## 生产码有无改动

**有，但只有一处性质：把 multer 抛出的客户端错误从 500 改成 4xx。** 依据：实测证明改前「类型被拒 / 未声明字段 / 超过 500MB / 畸形 multipart / 空 multipart / 音频规则不符」**全部回 500**（任务书允许此种情形的最小修正）。

`server.js` 三处：

1. `fileFilter` 改为产出带标记的错误（客户端回固定文案，不再回显文件名）
2. multer 中间件统一打 `isUploadError` 标记（**12 条路由的调用点一行未改**）
3. 末尾错误处理器增加上传分支：上传类错误 → 4xx（`LIMIT_FILE_SIZE` → 413，其余 → 400）；磁盘 I/O 错误（`err.syscall`）仍走 500

改前 → 改后：

| 场景 | 改前 | 改后 |
|---|---|---|
| 类型不被允许 | 500 | 400 `不支持的文件类型。` |
| 未声明字段名 | 500 | 400 `不支持的上传字段。` |
| 超过 500MB | 500 | 413 `文件超过大小限制。` |
| 畸形 / 空 multipart | 500 | 400 `上传请求无效，请检查文件类型与大小。` |
| 音频 mime/扩展名不符 | 500 | 400 `音频仅支持 mp3/m4a 格式。` |

## 待用户决定

1. **`heroImage` / `images` 字段没有类型过滤**（不在 `ALLOWED_TYPES` 里，`fileFilter` 直接放行）。这两个字段传 `.txt` 会被接受。是否纳入白名单属产品/安全口径，**本次未改**。
2. **`/admin/media` 与 `/admin/hero-images` 缺少文件时回 200 + 表单错误提示**（`请选择文件` / `请选择图片文件`），不是 4xx。既有产品行为，**本次未改**；是否要改 4xx 待定。
3. **作者工作台的部分用例复用种子数据** `w_honnoji` / `c_prologue`，因此只断言「不 5xx / 不崩 / 不留残file」，不断言具体 DB 写入结果（避免用例互相污染）。
4. **P2-1 flake（观察到，未追）**：全量采样中的随机失败全部落在**既有的** `tests/mvp.test.js`，每次命中不同断言（`403 !== 200` / `404 !== 302` / `401 !== 302` / `401 !== 400`），命中的路由（`/login`、`/admin/users/:id/suspend`、`/api/uploads/presign`）**都不经过 multer**，本次 diff 未触碰。
   **基线对照**（撤掉本次全部改动后同样循环 25 次）出现 2 次随机失败，失败率同量级 → **该 flake 是既有的、与本次改动无关**。按任务书「不追 P2-1 flake，重跑一次并记录，不要为它改程式码」处理：已记录，未改代码。
   本次新增的测试文件**单独跑 20 次全部 90/90 通过**，未观察到自身 flake。

## 卫生

- `package.json` / `package-lock.json` / `pnpm-lock.yaml` **零改动**
- `git diff --check` 干净
- 新测试用 `os.tmpdir()` 下的临时目录（`DATA_DIR` + `TEST_DB_FILE`），跑完整个目录删除，**工作树零残留**；`public/uploads/`、`data/` 保持干净
- 未触碰 `data/`、`.env`、任何凭据；未连数据库；未跑 `fly`；未探测公网；未改 `.agents/AGENTS.md`
- 未提交 `TASK_BRIEF.md`（留在工作树外 / 未追踪）
