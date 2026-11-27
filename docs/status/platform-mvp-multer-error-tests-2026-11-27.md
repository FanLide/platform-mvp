# platform-mvp 上传错误路径测试报告（multer 2.x 升级前置安全网）

- 日期：2026-11-27（夜间轮换）
- 分支：`muse/overnight-platform-mvp-20261127`（基线 main `2a25c9c`）
- 工作树：`/Volumes/ServerSSD/Development/worktrees/platform-mvp-multer-tests-20261127`
- 任务来源：11-11 体检报告 `docs/status/platform-mvp-health-2026-11-11.md` §5 P1-1 / §7 路线图第 1 项（「先补上传错误路径测试，再升级」）
- 本次只做前半句：**补上传错误路径测试**。**没有升级 multer，没有动任何依赖或 lockfile。**

---

## 1. 结论速览

| 项 | 结果 |
|---|---|
| 新增测试文件 | `tests/multer-error-paths.test.js`（90 个 test / 17 个 suite） |
| 生产码改动 | **有，且是最小改动**：`server.js` 共 3 处（详见 §4） |
| 基线（改前） | `npm test` = 51 pass / 0 fail / 18 suites |
| 改后 | `npm test` = **141 pass / 0 fail / 35 suites**（连跑 3 次 + 另 25 次采样，见 §6） |
| 新测试单跑 | 90 pass / 0 fail / 17 suites（连跑 20 次全绿） |
| 反向验证 | 撤掉生产码改动后，新测试 **61/90 失败** → 测试确实咬住了 bug |
| 依赖 / lockfile | `package.json`、`package-lock.json`、`pnpm-lock.yaml` **零改动**（`git diff --stat` 为空） |
| 工作树残留 | 新测试跑完不留任何文件；`public/uploads/`、`data/` 保持干净 |

---

## 2. 覆盖的端点 × 错误路径

multer 在 `server.js` 里只有**一个实例**（`upload`），被 12 条上传路由共用：

| # | 端点 | multer 模式 / 字段 | 鉴权 |
|---|---|---|---|
| 1 | `POST /admin/media` | `single('asset')` | admin |
| 2 | `POST /admin/hero-images` | `single('heroImage')` | admin |
| 3 | `POST /admin/work` | `single('cover')` | admin |
| 4 | `POST /admin/work/:id/edit` | `single('cover')` | admin |
| 5 | `POST /admin/work/:id/chapter` | `fields(audio_zh/ja/en, audio, video, images)` | admin |
| 6 | `POST /admin/chapter/:id/edit` | `fields(同上)` | admin |
| 7 | `POST /author/work` | `single('cover')` | 已批准作者 |
| 8 | `POST /author/work/:id/edit` | `single('cover')` | 已批准作者 |
| 9 | `POST /author/work/:id/chapter` | `fields(同上)` | 已批准作者 |
| 10 | `POST /author/chapter/:id/edit` | `fields(同上)` | 已批准作者 |
| 11 | `POST /author/chapter/:id/revision` | `fields(同上)` | 已批准作者 |
| 12 | `POST /profile/details` | `fields(avatar, banner)` | 登录用户 |

`scripts/seed-story.mjs` 的章节图片/音频上传走的就是 #5 `POST /admin/work/:id/chapter`（`postMultipart`，`files.images` / `files.audio_<lang>`），所以 seed-story 路径也在这张网里。

### 每个端点覆盖的错误路径（12 × 6 = 72 个 test）

| 路径 | 断言 |
|---|---|
| **超大文件**（超过 `limits.fileSize` = 500MB） | 4xx（实测 413），非 500；服务端不崩、不挂起；上传目录不留残file |
| **不允许的文件类型**（fileFilter 拒绝） | 4xx（实测 400），非 500；不回显文件名；上传目录不留残file |
| **未声明的字段名**（multer `LIMIT_UNEXPECTED_FILE`） | 4xx（实测 400），非 500；不留残file |
| **畸形 multipart body** | 4xx（实测 400），非 500；不留残file |
| **空 multipart body** | 4xx（实测 400），非 500；不留残file |
| **缺少文件字段** | 不 5xx、不崩；文件可选的端点正常成功（302），文件必填的端点回显既有错误提示 |
| 额外：**同一字段超出 `maxCount`** | 4xx（实测 400），不留残file |
| 额外：**音频 mime / 扩展名两条细规则** | `.wav` 与 `mime=application/octet-stream` 的 `.mp3` 均 4xx |

### 成功路径对照

每个被测端点至少一条合法上传仍然成功（`成功路径对照` suite，12 个 test）：

- 后台：作品封面、章节视频、章节编辑视频
- 作者工作台：新建/编辑作品封面、新建/编辑章节视频、提交改稿视频
- 用户资料：头像
- 另加 3 条针对性用例：真实「已批准作者」账号建作品并落盘封面 URL；章节 `images` 字段配图上传；章节 `audio_zh` 字段 mp3 上传

`/admin/media`、`/admin/hero-images`、`/admin/work` 的 happy path 已由 `tests/mvp.test.js` 覆盖，本文件不重复造（只引用）。

### 错误响应不泄露内部信息

独立 suite（2 个 test）+ 每个错误用例内联断言，逐条检查响应体：

- 不含堆栈帧（正则扫 `at fn (file:line:col)`）
- 不含仓库绝对路径、不含服务器临时目录路径
- 不含 `node_modules` 路径
- 不含 `/Users/`、`/Volumes/`、`/home/` 形式的服务器绝对路径

### 错误请求之后服务器仍然可用

每个错误用例之后都打一次 `GET /healthz`，断言 200 —— 直接覆盖「不崩、不挂起」。

---

## 3. 改动前的现况行为（问题实证）

在未打补丁的 `server.js` 上实测（同一份测试文件）：

| 场景 | 改前 | 改后 |
|---|---|---|
| 类型不被允许 | **500**（渲染 404 页） | 400 `不支持的文件类型。` |
| 未声明字段名 | **500** | 400 `不支持的上传字段。` |
| 超过 500MB | **500** | 413 `文件超过大小限制。` |
| 畸形 multipart | **500** | 400 `上传请求无效，请检查文件类型与大小。` |
| 空 multipart | **500** | 400 同上 |
| 音频规则不符 | **500** | 400 `音频仅支持 mp3/m4a 格式。` |

改前这些错误全部落到 `server.js` 末尾的通用错误处理器（`res.status(500).render('404')`），即「服务端内部错误」语义，客户端无法区分是自己请求有问题还是服务挂了。这正是 multer 1.x → 2.x 升级时最容易被放大成 500/崩溃的路径，所以本任务要先把它们钉成干净的 4xx。

---

## 4. 生产码改动（`server.js`，3 处，共 +48/-3 行）

改前 multer 的错误是**裸 Error**，直接落到通用 500 处理器。改动只做一件事：**把 multer 抛出的客户端错误接住，转成 4xx**。

### 4.1 `fileFilter` 改为产出带标记的错误（第 90-107 行）

```js
function uploadFilterError(clientMessage, detail) {
  const err = new Error(detail || clientMessage);
  err.isUploadError = true;
  err.uploadStatus = 400;
  err.uploadClientMessage = clientMessage;
  return err;
}
```

- `detail`（含原始文件名 / mimetype）只进服务端日志，**不发给客户端** —— 原来的 `不支持的文件类型（${kind}）：${file.mimetype}` 会把用户提供的文件名回显出去。
- 客户端文案固定为 `不支持的文件类型。` / `音频仅支持 mp3/m4a 格式。`。

### 4.2 multer 中间件统一打标记（第 108-120 行）

```js
const multerUpload = multer({ storage, fileFilter, limits: { fileSize: 500 * 1024 * 1024 } });
function tagUploadError(middleware) {
  return (req, res, next) => middleware(req, res, (err) => {
    if (!err) return next();
    err.isUploadError = true;
    next(err);
  });
}
const upload = {
  single: (name) => tagUploadError(multerUpload.single(name)),
  fields: (names) => tagUploadError(multerUpload.fields(names)),
};
```

`upload` 仍保留 `.single()` / `.fields()` 两个方法，**12 条路由的调用点一行都没改**。`upload.array/any/none` 在本仓库无人使用，故未实现（避免留死代码）。

### 4.3 末尾错误处理器增加上传分支（第 2662-2692 行）

```js
const UPLOAD_ERROR_RESPONSES = {
  LIMIT_FILE_SIZE: [413, '文件超过大小限制。'],
  LIMIT_UNEXPECTED_FILE: [400, '不支持的上传字段。'],
  LIMIT_FILE_COUNT: [400, '上传文件数量超出限制。'],
  LIMIT_PART_COUNT: [400, '上传内容超出限制。'],
  LIMIT_FIELD_KEY: [400, '上传字段名过长。'],
  LIMIT_FIELD_VALUE: [400, '上传字段内容过长。'],
  LIMIT_FIELD_COUNT: [400, '上传字段数量超出限制。'],
  MISSING_FIELD_NAME: [400, '上传字段缺少名称。'],
};
```

- `err.syscall` 存在（磁盘 I/O 错误）时**不**走 4xx，仍按 500 处理 —— 那是真服务端故障。
- 响应体是 `text/plain` 固定文案，无堆栈、无路径。
- 其余所有错误路径与改前完全一致（500 + 404 页），无回归。

### 为什么必须改生产码

任务书允许「只有在测试证明服务器当前会崩／挂／回 500 时才做最小生产码修正」。实测证明：multer 错误当前**一律回 500**（§3），且反向验证显示 61/90 个新测试因此失败。这属于任务书预设的「multer 错误未被处理」情形，所以做了上述最小修正。

### 未做的改动（明确留给 2.x 升级那一步）

- **没有升级 multer**，`package.json` / `package-lock.json` / `pnpm-lock.yaml` 零改动
- 没有调 `limits.fileSize`（仍 500MB）
- 没有动 `ALLOWED_TYPES`（`heroImage` / `images` 字段依旧不做类型过滤，见 §7 待决项）

---

## 5. 这些测试如何守住未来的 multer 2.x 升级

multer 1.4.5-lts.2 → 2.x 的破坏性变更集中在错误路径与边界处理（错误类型、错误码、multipart 解析的健壮性）。本安全网把「每一个上传端点在每一条错误路径上的对外契约」钉死：

1. **状态码契约**：上传错误必须是 4xx，永远不是 500。multer 2.x 若改变错误类型/错误码（例如 `MulterError` 的 `code` 命名、`fileFilter` 错误的抛出方式），本测试会立刻红。
2. **进程存活契约**：每个错误请求之后 `/healthz` 必须 200。2.x 若在错误路径上引入未捕获异常或未 resolve 的 stream，本测试会抓到。
3. **无残file契约**：被拒的上传不得在上传目录留下文件。multer 2.x 改动了文件清理流程，这一条最容易回归。
4. **不泄露契约**：错误响应体不得含堆栈或服务器路径。2.x 的错误对象结构不同，容易把 `err.stack` 之类的内容漏出去。
5. **happy path 契约**：12 个端点的合法上传必须仍然成功，且作者工作台的真实作者账号仍能落盘封面 URL。
6. **兼容点**：测试只依赖 HTTP 层可观察行为（状态码 / 响应体 / 目录内容 / 后续请求可用），**不依赖 multer 内部 API**（不 import `multer`、不读 `MulterError`、不 mock multer），所以换版本不需要改测试。

反向验证已经证明这张网有牙齿：撤掉 §4 的生产码改动，同一份测试文件 **61/90 失败**。

---

## 6. 测试数字（精确）

### 基线（改动前，`main` = `2a25c9c`）

```
ℹ tests 51   ℹ suites 18   ℹ pass 51   ℹ fail 0
```

### 改后（`server.js` + `tests/multer-error-paths.test.js`）

```
ℹ tests 141  ℹ suites 35  ℹ pass 141  ℹ fail 0
```

- 新增：**90 个 test**（141 − 51），**17 个 suite**（35 − 18）
- `npm test` 连跑 3 次：141/141 / 141/141 / 141/141 全绿
- 另做 25 次连续采样（`npm test` 循环）：24 次全绿，1 次出现 1 个失败 —— 见 §7 待观察项
- 新测试文件单跑：90 pass / 0 fail / 17 suites，连跑 20 次全绿
- 反向验证（撤掉生产码改动）：26 pass / **61 fail** / 90 tests

### 耗时

- `npm test` 全量：约 7.3–9.1 s（基线约 6.8–7.2 s；新增的大头是 12 条超大文件用例，各约 0.5–0.6 s）
- 新测试文件单跑：约 7.7 s
- 超大文件用例用 `ftruncate` 造稀疏文件，不占实际磁盘

---

## 7. 未覆盖 / 待用户决定

1. **`heroImage` 与 `images` 字段不做类型过滤**（`ALLOWED_TYPES` 里没有这两个 key，`fileFilter` 走 `if (!pattern) return cb(null, true)`）。因此这两个字段传 `.txt` 会被**接受**，本文件据实断言「不 5xx 且请求被正常处理」，并在此标注。是否要把它们纳入白名单（`heroImage` → `image/`、`images` → `image/`）是产品/安全口径，**本次不改**，留待用户拍板。
2. **`images` 字段的上限是 `maxCount: 8`**，`audio*` 是 `maxCount: 1`；本文件覆盖了 `audio_zh` 超出 `maxCount` 的情形。
3. **`/admin/media` 与 `/admin/hero-images` 在缺少文件时回 200 + 表单错误提示**（`请选择文件` / `请选择图片文件`），不是 4xx。这是既有产品行为（表单回显而非 API 语义），本文件据实断言并标注；是否要改成 4xx 属于产品决策，未改。
4. **种子数据 `w_honnoji` / `c_prologue` 被复用**：作者工作台的「编辑作品 / 编辑章节 / 提交改稿」用例都打到这两个 ID 上，因此这几个用例只断言「不 5xx + 不崩 + 不留残file」，没有断言具体 DB 写入结果（避免与其他用例互相污染）。
5. **P2-1 flake（观察到，未追）**：全量采样中出现随机失败，位置全部在**既有的** `tests/mvp.test.js`，且**每次落在不同的断言上**（`403 !== 200` / `404 !== 302` / `401 !== 302` / `401 !== 400`），命中的路由（`/login`、`/admin/users/:id/suspend`、`/api/uploads/presign`）**都不经过 multer**，本次 diff 未触碰。按任务书「不追 P2-1 flake，若全量测试出现一次随机失败，重跑一次并记录，不要为它改程式码」处理：已记录，未改代码。
   **基线对照**（撤掉本次全部改动：server.js 还原 + 新测试文件移走）同样循环 25 次，也出现 2 次随机失败（同样是 `mvp.test.js` 的不同断言）。两次采样的失败率同量级（2/25 vs 1/25），**说明该 flake 是既有的、与本次改动无关**；根因未定位（未在应用代码中找到 401 的产生点，也没能在 hook 里捕获到 401 的响应来源）。
   本次新增的 `tests/multer-error-paths.test.js` **单独跑 20 次全部 90/90 通过**，未观察到自身 flake。

---

## 8. 复现方式

```bash
# 全量
npm test

# 只跑新的安全网
node --test tests/multer-error-paths.test.js

# 反向验证（看测试是否咬得住 bug）：临时撤掉 server.js 改动后单跑新文件，应大量失败
```

测试文件自身的行为约定：

- 在 `require('../server')` **之前**设 `DATA_DIR` 与 `TEST_DB_FILE` 指向 `os.tmpdir()` 下的临时目录 → 数据库与上传目录都落在仓库外
- `after()` 里 `fs.rmSync(TMP_DIR, { recursive: true, force: true })` → 跑完无残留
- 错误路径用例用独立请求（`request(app)` + 显式 Cookie 头）而非复用 agent 的 keep-alive 连接，避免服务端中途断开超大上传时污染后续请求
