# platform-mvp 合并就绪度盘点与健康再基线报告（2026-12-15）

- **日期**：2026-12-15（清晨轮换）
- **工作树**：`/Volumes/ServerSSD/Development/worktrees/platform-mvp-overnight-20261215`
- **分支**：`muse/overnight-platform-mvp-20261215`
- **基线 `main`**：`48bc410`（`= origin/main`，相对 `2a25c9c` 领先 4 笔：`bdc8366`、`0ef8389`、`cc558a6`、`48bc410`）
- **范围声明**：全只读分支盘点（未执行真实 merge、未碰 `main`、未删分支/文件、未改生产代码/配置/依赖、未连数据库、未跑 `fly`、未探测公网）

---

## 1. 背景核实（已合并分支确认）

按 `git rev-list --left-right --count main...<branch>`（左＝`main` 领先、右＝分支领先）核实：

- `muse/overnight-platform-mvp-20261201`（`bdc8366`）：`3 / 0`（已进入 `main`，无需再盘）
- `muse/overnight-platform-mvp-20261205`（`cc558a6`）：`3 / 0`（已进入 `main`，无需再盘）
- 其余 6 条未合并分支全部逐条核实，见 §2。

---

## 2. 六条未合并分支总表（vs `main` `48bc410`）

所有冲突预测均使用只读命令 `git merge-tree --write-tree main <branch>`，改动规模取 `git diff --stat main...<branch>`。

| 分支（简称 / Tip） | 落后 / 领先 `main` | 改动规模与文件类型 | vs `main` 冲突预测与冲突文件 | 是否已被取代（代码/blob 核实依据） | 处理建议 |
|---|---:|---|---|---|---|
| `20261111` (`69a33af`) | 4 / 4 | 6 files, `+256/-20`<br>代码：`lib/db.js` (+8/-1), `lib/csrf.js` (+9/-1)<br>测试：`tests/db-write.test.js` (+78)<br>lockfile：`package-lock.json` (+22/-18)<br>文档：`DONE.md` (+44), `docs/status/platform-mvp-health-2026-11-11.md` (+95) | **冲突（2 文件）**<br>- `DONE.md` (add/add)<br>- `lib/csrf.js` (content)<br>（`package-lock.json` 可自动合并且产物为合法 JSON） | **代码与安全补丁未被取代**；旧文档部分过时：<br>- `main:lib/db.js:65` 仍为直接 `fs.writeFileSync`，无 `writeJsonAtomic`<br>- `main:lib/csrf.js:44-45` 仍为 `===`，无 `timingSafeEqual`<br>- `main:package-lock.json` 仍停留在旧版 `body-parser 1.20.5`、`brace-expansion 2.1.1`、`express 4.22.2`、`proxy-addr 2.0.7`、`qs 6.15.3`（`20261111` 已升至 `1.20.9` / `2.1.8` / `4.22.3` / `2.0.8` / `6.16.2`）<br>- 11-11 报告中 P1-2 XSS 已被 `0ef8389` 修复，基线数字 51/18 已被 12-09 的 69/22 取代 | **拆选合并（推荐只取部分文件/提交）**：<br>① 合并 `lib/db.js` + `tests/db-write.test.js`<br>② 手工移植 `lib/csrf.js` 的 `timingSafeEqual`（保留 `main` 的 `CSRF_DEBUG`）<br>③ `package-lock.json` 建议在 `main` 上重跑 `npm audit fix` 而非直接套用 11-11 旧 lockfile 补丁<br>④ 舍弃 `DONE.md`；`docs/status/platform-mvp-health-2026-11-11.md` 按需归档 |
| `20261115` (`f94df7e`) | 4 / 2 | 2 files, `+34/-0`<br>代码：`server.js` (+3)<br>文档：`docs/status/platform-mvp-next-step-2026-11-15.md` (+31) | **无冲突**（clean tree `01e9c9d`） | **未被取代**：`main:server.js:2657-2668` 的 `require.main === module` 块仍无开发环境 `SESSION_SECRET` 缺失警告 | **可直接合并**（风险极低，仅主入口 3 行 `console.warn` + 状态报告） |
| `20261119` (`59cb959`) | 4 / 2 | 2 files, `+98/-0`<br>文档：`DONE.md` (+19), `docs/status/platform-mvp-fly-diagnosis-2026-11-19.md` (+79) | **冲突（1 文件）**<br>- `DONE.md` (add/add) | **线上结论已被 `20261123` 续查更新，但含唯一日志原文证据**：11-19 报告留存了当时 100 行 Fly 日志中的去识别化 Postgres `FATAL XX000` 完整堆栈（11-23 复查时 Fly 日志缓冲已空） | **不整支合并；只取报告归档后删分支**：仅提取 `docs/status/platform-mvp-fly-diagnosis-2026-11-19.md`（若需留存历史取证），舍弃 `DONE.md` |
| `20261123` (`d4ec12b`) | 4 / 1 | 2 files, `+183/-0`<br>文档：`DONE.md` (+37), `docs/status/platform-mvp-fly-recheck-2026-11-23.md` (+146) | **冲突（1 文件）**<br>- `DONE.md` (add/add) | **未被取代**（最新一次线上 Fly v43 复查记录，含 11-21 Proxy 触发复发与日志缓冲清空证据；但仅限文档，无代码改动） | **不整支合并；只取报告归档后删分支**：仅提取 `docs/status/platform-mvp-fly-recheck-2026-11-23.md`，舍弃 `DONE.md` |
| `20261127` (`387ffcf`) | 4 / 1 | 4 files, `+986/-3`<br>代码：`server.js` (+48/-3)<br>测试：`tests/multer-error-paths.test.js` (+626，90 tests / 17 suites)<br>文档：`DONE.md` (+69), `docs/status/platform-mvp-multer-error-tests-2026-11-27.md` (+243) | **冲突（1 文件）**<br>- `DONE.md` (add/add)<br>（`server.js` 自动合并干净，无冲突标记） | **未被取代，高价值**：`main:server.js` 仍无 `uploadFilterError`、`tagUploadError`、`UPLOAD_ERROR_RESPONSES`，multer 客户端错误仍落入 500 兜底；`tests/multer-error-paths.test.js` 亦不在 `main` | **推荐合并（排除 `DONE.md`）**：合入 `server.js` + `tests/multer-error-paths.test.js` + `docs/status/platform-mvp-multer-error-tests-2026-11-27.md`，舍弃旧 `DONE.md`；合入后 `npm test` 预计从 69/22 增至 159/39 |
| `20261209` (`2ad5673`) | 0 / 1 | 2 files, `+155/-0`<br>文档：`DONE.md` (+31 追加), `docs/status/platform-mvp-health-2026-12-09.md` (+124) | **无冲突**（clean tree `4e67c45`，可直接 fast-forward） | **未被取代**：虽本轮（12-15）重跑了健康再基线，但 12-09 含 26 次 `CSRF_DEBUG=1` 观测矩阵数据（1,254 次测试 0 失败、26 行预期诊断分类），`main` 尚无此记录 | **直接 fast-forward 合并**（最零摩擦） |

---

## 3. 六条分支两两冲突矩阵（15 组）

使用 `git merge-tree --write-tree <branchA> <branchB>` 遍历全部 $\binom{6}{2} = 15$ 组：

- **无冲突组（5 组）**：`20261115` 与其余全部 5 条分支（`1111` / `1119` / `1123` / `1127` / `1209`）两两均无冲突（因 `20261115` 未触碰 `DONE.md` 且 `server.js` 改动区与 `20261127` 不重叠）。
- **有冲突组（10 组）**，全部列出如下：

| # | 分支 A | 分支 B | 冲突文件与冲突类型 | 根因说明 |
|---:|---|---|---|---|
| 1 | `20261111` | `20261119` | `DONE.md` (add/add) | 共同祖先 `2a25c9c` 无 `DONE.md`，两边各自新建 |
| 2 | `20261111` | `20261123` | `DONE.md` (add/add) | 同上 |
| 3 | `20261111` | `20261127` | `DONE.md` (add/add) | 同上 |
| 4 | `20261111` | `20261209` | `DONE.md` (add/add)<br>`lib/csrf.js` (content) | `20261209` 基于 `main` (`48bc410`)，已含 `DONE.md` 与 `cc558a6` 的 `lib/csrf.js` 诊断块；与 `20261111` 的 `sameToken` 改动重叠 |
| 5 | `20261119` | `20261123` | `DONE.md` (add/add) | 共同祖先 `2a25c9c` 无 `DONE.md`，两边各自新建 |
| 6 | `20261119` | `20261127` | `DONE.md` (add/add) | 同上 |
| 7 | `20261119` | `20261209` | `DONE.md` (add/add) | 同上（`20261209` 侧由 `main` 继承 `DONE.md`） |
| 8 | `20261123` | `20261127` | `DONE.md` (add/add) | 同上 |
| 9 | `20261123` | `20261209` | `DONE.md` (add/add) | 同上 |
| 10 | `20261127` | `20261209` | `DONE.md` (add/add) | 同上 |

**关键结论**：跨分支的真实代码冲突**仅有 1 处**——`20261111` 与 `main`（及基于 `main` 的 `20261209`）在 `lib/csrf.js` 的内容冲突；其余全部 9 组冲突均仅为根目录 `DONE.md` 的 `add/add` 冲突。`20261115` 与 `20261127` 虽然都改了 `server.js`，但实测 `merge-tree` 合并干净：`20261127` 改在第 87–115 行及末尾错误中间件（第 2647–2653 行附近），`20261115` 改在 `if (require.main === module)` 入口（第 2657 行），互不重叠。

---

## 4. 建议合并顺序与每步注意事项

> 以下顺序以「先零冲突、再低风险代码、最后拆选处理冲突与文档归档」为原则，供用户拍板后执行（本轮不实施）。

1. **第 1 步：`20261209`（fast-forward 合并）**
   - 理由：基于当前 `main` (`48bc410`)，0 冲突，纯文档记录（12-09 再基线 + 26 次 P2-1 矩阵），先落袋把 `DONE.md` 与观测记录定基。
   - 注意：合并后即可安全删除 `20261209` 分支与对应工作树。
2. **第 2 步：`20261115`（直接合并或 cherry-pick 2 笔提交）**
   - 理由：对 `main` 及 `20261209` 均 0 冲突；仅新增 3 行开发环境 `SESSION_SECRET` 警告与 1 份状态报告。
   - 注意：合并后跑全量 `npm test` 验证回归。
3. **第 3 步：`20261127`（合并并丢弃其 `DONE.md`，保留代码/测试/状态报告）**
   - 理由：`server.js` 与 `main` 及 `20261115` 均自动合并干净，补齐 12 条上传路由的 90 项 multer 错误路径安全网，且修复了上传客户端错误返 500 的问题（为后续 multer 2.x 升级铺路）。
   - 注意：
     - 合并时以 `main` 的 `DONE.md` 为准（放弃 `20261127` 的 `DONE.md`），避免覆写 12-01/12-05/12-09 记录。
     - 合并后串行跑全量 `npm test`（预期 159 pass / 39 suites），确认新增 90 项测试与 `0ef8389` 的 18 项 Markdown 消毒测试无相互干扰。
4. **第 4 步：`20261111`（按文件/提交拆选移植，不建议整支粗暴合并）**
   - 理由：含 3 项高价值改动（`lib/db.js` 原子写入 + `tests/db-write.test.js`、`lib/csrf.js` 的 `timingSafeEqual`、`package-lock.json` 5 个传递依赖安全补丁），但与 `main` 在 `DONE.md` 和 `lib/csrf.js` 有冲突，且其 `package-lock.json` 生成于引入 `sanitize-html` 之前。
   - 注意：
     - **原子写入**：可直接取 `lib/db.js` 与 `tests/db-write.test.js`（对 `main` 0 冲突）。
     - **`timingSafeEqual`**：人工合入 `lib/csrf.js`（详见 §5），务必保留 `main` 的 `CSRF_DEBUG=1` 诊断块。
     - **依赖安全补丁**：与其合并 11-11 的 lockfile hunk，不如在 `main` 上执行一次受控的 `npm audit fix`（经用户批准且允许访问 registry 时），一次覆盖旧 4 项漏洞及 `sanitize-html` 引入后的全部传递依赖。
     - **文档**：舍弃 `DONE.md`；`docs/status/platform-mvp-health-2026-11-11.md` 如需追溯 P0/P1/P2 初始编号可单文件保留，否则可不合入。
5. **第 5 步：`20261119` 与 `20261123`（只取报告归档，或直接舍弃）**
   - 理由：两条均为纯文档分支，均与 `main` 在 `DONE.md` 存在 `add/add` 冲突，零生产代码价值。
   - 注意：若希望保留 Fly v43 故障与 11-21 复发的完整证据链，仅用只取单文件方式把 `docs/status/platform-mvp-fly-diagnosis-2026-11-19.md`（唯一 100 行日志堆栈）与 `docs/status/platform-mvp-fly-recheck-2026-11-23.md` 合入 `main`，舍弃两分支的 `DONE.md`，随后可清理两条分支；若线上排障已另处存档，也可由用户拍板直接舍弃。
6. **第 6 步：清理 `20261201`、`20261205` 及已处理分支**
   - `20261201` 与 `20261205` 已领先 `main` 0 笔，待用户确认后可一并删除本地分支引用。

---

## 5. `crypto.timingSafeEqual` 单独移植评估（只评估，不实施）

### 5.1 源分支现状（`muse/overnight-platform-mvp-20261111`）

- 提交：`d9af9d8`（`fix(db,csrf): atomic db.json writes and timing-safe CSRF token comparison`）
- 文件与行号：`lib/csrf.js:39-54`
  - `lib/csrf.js:39-45` 新增辅助函数 `sameToken(a, b)`：
    - 类型与非空校验：`if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;`
    - 转 `Buffer` 并比较字节长度：`if (ba.length !== bb.length) return false;`（避免 `crypto.timingSafeEqual` 对不等长 Buffer 抛出 `RangeError`，且对多字节 UTF-8 安全）
    - 调用 `crypto.timingSafeEqual(ba, bb)`
  - `lib/csrf.js:52` 将原 `fromBody === fromCookie || fromHeader === fromCookie` 替换为 `sameToken(fromBody, fromCookie) || sameToken(fromHeader, fromCookie)`。

### 5.2 `main` 现状（`48bc410`）

- 文件与行号：`lib/csrf.js:4, 39-63`
  - 第 4 行已引入 `const crypto = require('crypto');`（无需新增依赖或 require）。
  - 第 44–45 行在 `protect()` 中分别计算：
    ```js
    const bodyMatches = !!fromCookie && fromBody === fromCookie;
    const headerMatches = !!fromCookie && fromHeader === fromCookie;
    ```
  - 第 46 行放行判断：`if (bodyMatches || headerMatches) return next();`
  - 第 47–61 行在 `process.env.CSRF_DEBUG === '1'` 时输出单行 JSON 诊断（含 `bodyMatches`、`headerMatches` 与各 token 存在/长度，不输出明文）。

### 5.3 单独移植冲突面与风险评估

- **冲突文件数**：仅 **1 个文件**（`lib/csrf.js`），其余任何文件及其他 5 条分支均未触碰 `lib/csrf.js`。
- **移植改变量**：约 `+9 / -2` 行（在第 38–39 行间插入 `sameToken(a, b)`，并将第 44–45 行改为 `sameToken(fromBody, fromCookie)` 与 `sameToken(fromHeader, fromCookie)`）。
- **与 P2-1 诊断兼容性**：完全兼容。`bodyMatches` 与 `headerMatches` 布尔语义在所有合法/非法输入下保持一致，且对非字符串输入（如重复 header 数组或对象）同样安全返回 `false` 而不抛异常；`CSRF_DEBUG=1` 的 JSON 字段与输出时机零变化。
- **测试覆盖**：现有 `tests/mvp.test.js`（CSRF 缺 cookie 403、form/header token 放行）与 `tests/markdown-sanitize-integration.test.js:160-165`（缺 token 403）均直接覆盖；实施移植时建议补 1 组单元测试覆盖「等长不等内容 / 不等长 / 多字节字符 / 非字符串输入」边界，防止回归。
- **综合评级**：**低风险、极小冲突面、可独立 cherry-pick/手工移植**，不依赖 `20261111` 其余改动。

---

## 6. 健康再基线（2026-12-15）

### 6.1 运行环境与依赖安装

- 运行时：Node `v25.6.1`、npm `11.9.0`
- npm 缓存：`/Volumes/ServerSSD/.caches/npm`
- 安装命令：`npm ci --offline --no-audit --no-fund` → 成功，安装 217 packages（耗时 2s），复现既有 `multer@1.4.5-lts.2` 停用警告；未联网、未改 `package-lock.json`。

### 6.2 串行全量 `npm test` 结果（与 12-09 基线对照）

| 轮次 | tests | suites | pass | fail | cancelled / skipped / todo | TAP `duration_ms` | Wall 耗时 |
|---|---:|---:|---:|---:|---|---:|---:|
| 12-09 参考基线（`48bc410`，3 次未开诊断均值） | 69 | 22 | 69 | 0 | 0 / 0 / 0 | ~6638.7 ms | 6959.3 ms |
| **12-15 Run 1（串行）** | **69** | **22** | **69** | **0** | **0 / 0 / 0** | **6764.79 ms** | **7060 ms** |
| **12-15 Run 2（串行）** | **69** | **22** | **69** | **0** | **0 / 0 / 0** | **6781.95 ms** | **7092 ms** |

- **对照结论**：测试总数（69）、suites 数（22）、通过率（100%，0 fail）与 12-09 完全一致；耗时与 12-09 同量级（约 6.76–6.78s TAP / 7.06–7.09s wall），本轮未观察到 P2-1 flake。
- **测试残档清理**：每次全量 `npm test` 会在 `public/uploads/` 遗留 1 个 hero 测试 PNG（源自 `tests/mvp.test.js:647` 上传用例未清理落盘文件）。2 次运行共产生 2 个残档（`mxnq9iap_platform-mvp-hero-test.png`、`mxnq9nrk_platform-mvp-hero-test.png`），均已**移动**至 `/tmp/platform-mvp-test-residue-20261215/`（未直接删除），`public/uploads/` 恢复为仅含 `.gitkeep`。

---

## 7. 文档漂移小修记录（明确与现况矛盾处）

仅修改非 dated 运营/说明文档中经代码核实明确矛盾的 3 处叙述，未动任何 `.js` / `.json` / 配置 / 凭据 / dated 历史报告，且所改 3 个文件均与上述 6 条未合并分支**零重叠**：

| # | 文件与位置 | 改前 | 改后 | 核实依据（文件:行） |
|---:|---|---|---|---|
| 1 | `AGENT.md:6` | `双语（中文/日文），三种角色（guest / user / admin）...` | `三语（中文/日文/英文），三种角色（guest / user / admin）...` | `lib/i18n.js:1,1312`（`SUPPORTED = ['zh', 'ja', 'en']`）、`lib/mailer.js:2`（三套模板）、`AGENT.md:77`（要求同时加 `zh/ja/en`） |
| 2 | `README.md:56,67` | 仅列出 `CLOUDFLARE_EMAIL_ACCOUNT_ID` / `CLOUDFLARE_EMAIL_API_TOKEN` / `MAIL_FROM` 为唯一发信通道，未提 `RESEND_API_KEY` | 补齐推荐配置 `RESEND_API_KEY` / `MAIL_FROM`，标注 `CLOUDFLARE_EMAIL_*` 为未设 `RESEND_API_KEY` 时的备选；功能列表同步改为「Resend（优先）或 Cloudflare Email Service」 | `lib/notify.js:5-20`（`selectProvider()` 优先 `resend`，其次 `cloudflare`，否则 `log`）、`.env.example:25-32`（`RESEND_API_KEY` 标为 recommended，`CLOUDFLARE_EMAIL_*` 标为 Legacy） |
| 3 | `web/README.md:1-3,27-35` | 称「阶段 2 骨架」「当前仅为骨架 + 验证页，不接管任何线上页面」，目录仅列 `index.astro`，把 `/novels`、`/work/:slug`、章节阅读器列为「下一步（阶段 3）」 | 更新为准确反映现状：`web/src/pages/` 已实现首页/小说/视频/作品详情/章节阅读器（复用服务端 Markdown 消毒）/书架/历史/登录等 8 个页面；说明默认 `Dockerfile` 仍为纯 Express，全栈部署通过 `Dockerfile.fullstack` + `Caddyfile` 将读者展示页路由至 Astro（`:4321`） | `web/src/pages/`（8 个 `.astro` 页面）、`web/src/components/WorkCard.astro`、`web/src/lib/data.ts:195`（加载 `services/markdown.js`）、`Caddyfile:25-26`、`Dockerfile:1-18`、`Dockerfile.fullstack:1-2` |

> 注：`docs/06-改造方案-Astro迁移与分类重构.md`、`docs/status/markdown-sanitize-inventory-20261201.md`、`docs/status/platform-mvp-flake-p21-20261205.md` 均属阶段/时间点历史记录，不属漂移，保持原样未改。

---

## 8. 待用户决定清单（2026-12-15 更新版）

| 优先级 | 事项 | 当前状态与决策依据 | 建议选项 |
|---|---|---|---|
| **高** | **6 条未合并分支的合并/清理**（另含已进 `main` 的 `20261201`、`20261205`） | 已完成全量 `merge-tree` 与代码核实（见 §2–§4）：仅 `20261111` 存在 1 处真实代码冲突（`lib/csrf.js`），其余冲突均为 `DONE.md` | 按 §4 顺序合并 `1209` → `1115` → `1127`（弃旧 `DONE.md`）→ 拆选 `1111`；`1119`/`1123` 仅归档报告或直接删分支；清理已合入的 `1201`/`1205` |
| **高** | **移除或收紧 `.agents/AGENTS.md` 中的 Auto Deploy 规则** | `.agents/AGENTS.md` 仍要求提交后自动 `fly deploy`（11-19 / 11-23 报告已列为最高流程风险） | 改为显式授权才部署，避免夜间/诊断分支误触发线上部署 |
| **中** | **`crypto.timingSafeEqual` 移植到 `main`** | `main:lib/csrf.js:44-45` 仍为 `===`；单独移植仅改 1 文件 `+9/-2` 行，与 `CSRF_DEBUG=1` 完全兼容（见 §5） | 批准单独移植（或随 `20261111` 拆选一并完成）并补边界单测 |
| **中** | **4 项既有传递依赖漏洞修复**（`proxy-addr` / `body-parser` / `brace-expansion` / `qs`） | `main:package-lock.json` 仍停留在 `2a25c9c` 旧版本，尚未吸收 `20261111` 的 `npm audit fix` | 授权联网在 `main` 上执行一次 `npm audit fix` 并验证 `npm test` |
| **中** | **`multer` 1.4.5-lts.2 → 2.x 升级** | `npm ci` 持续报 deprecation 警告；`20261127` 已准备好 90 项上传错误路径安全网 | 先合并 `20261127` 安全网，再排期升级 `multer` 2.x |
| **低** | **P2-1 flake 后续去留** | 12-05（70 次）、12-09（26 次）、12-15（2 次）连续 98+ 次未复现；`CSRF_DEBUG=1` 诊断已在 `main` 常驻 | 决定是否关闭 P2-1 跟踪或保留 `CSRF_DEBUG` 门控代码作长期护栏 |
| **低** | **`tests/mvp.test.js:647` hero 上传残档自动清理** | 每次全量 `npm test` 都会在 `public/uploads/` 遗留 1 个 `*_platform-mvp-hero-test.png` | 批准在 `tests/mvp.test.js` 的 `after()` 钩子或设置临时 `DATA_DIR` 时隔离/清理该测试上传文件 |
| **低** | **Fly v43 线上 Postgres `FATAL XX000` 排障与备份** | 需数据库所有者核查 pooler/租户路由状态；`scripts/backup-data.js` 仍无定时任务 | 由服务所有者查控制面日志；收费前补异地自动备份 |
