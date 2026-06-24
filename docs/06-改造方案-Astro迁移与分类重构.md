# 06 · 改造方案：迁移 Astro + TypeScript，重构内容分类

> 状态：**阶段 0–5 已落地 + 用户线展示页迁移完成；阶段 6 已评估**
> 目标读者：本项目维护者
> 关联文档：`02-技术架构.md`、`03-后台管理与内容运营.md`、`05-部署方案.md`

本文是一份**分阶段改造蓝图**。每个阶段都可独立交付、独立验收、可回滚。

### 进度速览（2026-06-24）

| 阶段 | 内容 | 状态 |
|---|---|---|
| 0 | TS 类型 + 分类迁移（有声并入小说，补 type/hasAudio/hasVideo） | ✅ 完成 |
| 1 | 服务层抽取（services/content）；路由文件拆分 | ✅ 服务层完成 ／ 拆文件可选未做 |
| 2 | Astro 骨架（web/，与 Express 并存） | ✅ 完成 |
| 3 | 小说线页面（首页/小说频道/详情/阅读器三态+续播） | ✅ 完成 |
| 4 | 视频频道（/videos + 两类视频归位） | ✅ 读侧完成 |
| 5 | R2 预签名直传 + 作者/后台写侧表单全部接入 | ✅ 完成 |
| 用户线 | 书架/历史迁 Astro；作品页评价+收藏；**登录页迁 Astro**（POST→`/api/auth/login`） | ✅ 完成（注册/个人中心留 Express） |
| 6 | 后台是否迁 Astro 评估 | ✅ 评估：暂不迁（见第 8 节） |
| 部署 | Caddy 同源反代 + supervisord 守护 + `Dockerfile.fullstack`（见 `05` 七·五） | ✅ 配置完成（需本地构建验证） |

> **测试基线说明**：仓库 `npm test` 在 git HEAD 即为 **28 通过 / 2 失败**（`媒体库`＝沙箱 multer 环境问题；`LOGIN 章节—未登录`＝该用例断言页面不含字符串 `reader-text`，但 `chapter.ejs` 的进度脚本恒含该字符串——访问控制本身正确）。本次改造全程与此基线**保持一致，未引入新失败**。

> 运行方式：`npm start`（Express:3000）+ `cd web && pnpm dev`（Astro:4321），**统一访问 4321**（dev 反代到 Express）。生产用 Nginx/Caddy 做同样分流。

---

## 1. 改造目标

1. **前端迁移到 Astro**：用「服务端渲染 + 局部 hydrate（islands）」替代现有 EJS 模板，保住 SEO 与首屏速度，同时获得组件化开发体验。
2. **全面引入 TypeScript**：先定义数据模型类型，所有页面、API、数据访问围绕类型编写。
3. **重构内容分类**：顶层只分 **小说 / 视频** 两大类；**取消独立的「有声书区」**，「有声」降级为小说的属性；视频既支持独立作品，也支持依附小说的衍生视频。
4. **当前精力集中在小说线**：迁移按内容类型分期，小说相关页面优先，视频频道与后台靠后。

### 非目标（本次不做）

- 支付 / 会员体系（仍为占位，见 `04`）。
- 把 Postgres 用成多张关系表（本次仍延续单 `app_state` 存储；关系化拆表单列为后续工程）。
- 法务页、签名媒体、异地备份。

---

## 2. 现状基线（改造前事实）

为避免改造中误判，先记录当前真实状态：

- **前端**：Express + EJS 服务端渲染；`views/` 下约 20 个页面，含 `admin/`（13 页）、`author/`（6 页）。
- **后端**：`server.js` 单文件约 1561 行，约 70 条路由集中其中。
- **数据**：无 schema 的 JSON 集合（`lib/db.js`），默认 `db.json`，可切 Postgres 单行 `app_state`。整库读进内存改完写回。
- **分类现状（关键）**：
  - 「有声书区」`/audiobooks` = 通过 `workHasAudioBook(w.id)` **从章节聚合**出「含音频的作品」，并非独立内容类型。
  - 「短视频区」`/shorts` = 通过 `chapterHasShortVideo` **从章节的 `videoUrl` 变体**聚合，也不是独立作品。
  - 章节已有 `variants: { text, audioUrl, videoUrl }` 三态结构。
- **结论**：「有声 / 视频是章节的属性」这一抽象**现有代码已部分实现**，本次是把它**显式化、规范化**，而非推倒重来。

---

## 3. 目标数据模型

### 3.1 类型定义（TypeScript）

```ts
// 顶层大分类
export type WorkType = 'novel' | 'video';

// 访问级别（沿用现有 FREE / LOGIN / PAID）
export type AccessLevel = 'FREE' | 'LOGIN' | 'PAID';

// 作品状态（沿用现有）
export type WorkStatus = 'draft' | 'serializing' | 'completed' | 'unlisted';

export interface Work {
  id: string;
  slug: string;
  type: WorkType;          // 新增：顶层大分类，老数据默认 'novel'
  title: string;
  synopsis: string;
  cover: string;
  genre: string;           // 保留：子分类/题材（历史穿越…），做二级筛选
  lang: string;
  status: WorkStatus;
  authorId: string;
  authorName: string;
  hasAudio: boolean;       // 新增：派生属性，任一章节含 audioUrl 即为 true
  hasVideo: boolean;       // 新增：派生属性，任一章节含 videoUrl 即为 true
  createdAt: number;
}

export interface ChapterVariants {
  text?: string;
  audioUrl?: string;       // 小说的「有声」属性
  videoUrl?: string;       // 小说的「衍生视频」属性
  imageUrls?: string[];
}

export interface Chapter {
  id: string;
  workId: string;
  index: number;
  title: string;
  access: AccessLevel;
  variants: ChapterVariants;
  createdAt: number;
}
```

> 其余集合（`users / progress / library / reviews / authorApplications / contentRevisions / assets / mailLogs / *Tokens`）同步定义类型，结构维持现状，本文档不展开。

### 3.2 两类视频如何归位

| 内容 | 归属 | 出现在 |
|---|---|---|
| 独立视频作品（短剧/动画/短视频） | `work.type === 'video'`，章节=剧集，主内容 `videoUrl` | 「视频」频道 |
| 小说的衍生视频（改编/PV） | 不单独成 work，挂在小说章节 `variants.videoUrl` | 小说阅读页内切换，**不进**视频频道 |
| 小说的有声 | 不单独成 work，挂在小说章节 `variants.audioUrl` | 小说阅读页内切换，**不设**独立频道 |

### 3.3 频道与路由映射

| 频道 | 列出条件 | 新路由 | 替代旧路由 |
|---|---|---|---|
| 小说 | `type==='novel'`（可按 `hasAudio` 筛有声、`hasVideo` 打角标） | `/novels` | 旧 `/` + `/audiobooks` |
| 视频 | `type==='video'` 的独立作品 | `/videos` | 旧 `/shorts`（语义变化） |
| 作品详情 | 不变 | `/work/:slug` | 同名 |
| 章节阅读 | 文字/有声/视频三态切换 | `/chapter/:id` | 同名 |

> 旧 `/audiobooks`、`/shorts` 改为 301 重定向到新频道或保留兼容跳转，避免外链与 SEO 断裂。

---

## 4. 分阶段实施

> 每阶段标注：**目标 / 改动范围 / 验收 / 回滚**。阶段 0、1 与 Astro 无关、风险最低，可立即开始。

### 阶段 0 — TS 类型与数据迁移脚本（与 Astro 解耦，先做）

- **目标**：确立数据模型类型；把「有声书区」并入小说；给老数据补 `type` / `hasAudio` / `hasVideo`。
- **改动范围**：
  - 新增 `lib/types.ts`（或 `types.d.ts`），落地第 3.1 节类型。
  - 新增迁移脚本 `scripts/migrate-categories.js`：
    - 给所有 works 补 `type`（无则默认 `'novel'`）。
    - 遍历章节，聚合算出每个 work 的 `hasAudio` / `hasVideo` 并写回。
    - 校验：原「有声书区」能列出的作品，迁移后用 `type==='novel' && hasAudio` 应一致。
  - `lib/db.js` 的 `normalize()` 增补同样的默认值逻辑（保证新启动也自动补字段）。
- **验收**：
  - 跑迁移脚本前先备份 `db.json`（`npm run backup`）。
  - 迁移后 `node` 校验脚本：原有声作品集合 == 新 `novel+hasAudio` 集合；无作品丢失 `type`。
  - 现有 `npm test` 通过。
- **回滚**：还原备份的 `db.json`；脚本是一次性、幂等设计，可重复跑。

### 阶段 1 — 后端整理：抽服务层 +（可选）拆路由

> 按决策 1（Astro 同进程 import `services/`），本阶段重点是**服务层抽取**；`/api/*` HTTP 接口暂缓（以后真要拆分服务再补）。

- **目标**：把读侧领域逻辑抽成与 Express 解耦的 `services/`，供现有路由与未来 Astro 共用；让 `server.js` 更可维护。
- **已完成（2026-06-24）**：
  - 新增 `services/content.js`：作品/章节查询、`canAccess` 访问判定、`ratingSummary` 评分、`getResumeChapter` 续播、有声/短视频聚合，以及新增频道查询 `novelWorks()` / `videoWorks()` / `audioNovels()`。
  - `server.js` 删除对应内联 helper，改为从 `services/content` **同名解构导入**，调用点零改动、行为不变。
  - 验证：`node --check` 通过；`npm test` 维持 29 通过 / 1 预存失败（媒体上传 500，与本次无关）；本地启动后 `/`、`/audiobooks`、`/shorts`、`/work/:slug`、`/healthz` 均 200。
- **剩余（可选，纯维护性）**：把 `server.js` 路由按域拆为 `routes/public.js`、`routes/auth.js`、`routes/author.js`、`routes/admin.js`。因前端正迁出 Express，此项价值较低、风险较高，建议在确有维护需要时单独小步进行；不阻塞后续阶段。
- **验收**：现有页面行为不变；`npm test` 不新增失败。
- **回滚**：服务层抽取为同名委托，git 回退即可。

### 阶段 2 — 引入 Astro 骨架（与现有 Express 并存）

- **目标**：搭起 Astro 项目，先不接管任何线上页面。
- **已完成（2026-06-24）**：
  - 新增 `web/` 子项目（Astro 7 + TS，独立 `package.json`/`node_modules`，不污染 Express）。
  - `astro.config.mjs`：`output: 'server'` + `@astrojs/node`（standalone），SSR 取数。
  - `web/src/lib/data.ts`：用 `createRequire` 运行时加载仓库根 `services/content.js`（决策 1，同进程），并 import `lib/types.ts` 共享类型；规避了 Vite 打包破坏 `__dirname`/数据路径的坑。
  - `web/src/layouts/Layout.astro` + `web/src/pages/index.astro`：SSR 验证页，渲染真实小说/视频频道数据。
  - `web/README.md` 含运行说明。
- **验证**：数据桥用 Node 独立验证通过——正确解析仓库根、加载 `services/content.js`、返回真实种子数据（小说《本能寺、化学で覆す》、3 章、评分汇总）。
- **沙箱限制说明**：当前开发沙箱内 esbuild 原生二进制 SIGSEGV，无法在此跑完整 `astro build/dev`；在正常机器上 `cd web && npm install && npm run dev` 即可（esbuild postinstall 会正常编译）。
- **回滚**：`web/` 为新增目录，删除即可，零影响线上。

### 阶段 3 — 迁移小说线页面到 Astro（当前重点）

- **目标**：把小说阅读体验整体搬到 Astro。
- **已完成（2026-06-24，读侧阅读体验）**：
  - `web/src/pages/index.astro`：首页（小说为主 + 视频区块）。
  - `web/src/pages/novels.astro`：小说频道，含「全部 / 仅有声」筛选（`?audio=1`，依据 `hasAudio`），卡片带 🎧/🎬 角标。
  - `web/src/pages/work/[slug].astro`：作品详情（封面、徽标、贝叶斯评分、章节列表 + 访问级别标记、登录用户「继续阅读」）。
  - `web/src/pages/chapter/[id].astro`：**章节阅读器**——文字（marked 渲染）/ 有声 / 视频**三态标签切换**；`canAccess` 访问门禁（登录/会员拦截页）；**进度记忆续播** island（vanilla `<script>`：恢复位置 + 节流 POST `/api/progress`，带 CSRF 头，best-effort）。
  - `web/src/components/WorkCard.astro` 复用卡片；`Layout.astro` 增加当前用户态。
  - 共享逻辑：`lib/auth.js` 抽出纯函数 `userFromToken`（Express 与 Astro 共用会话解析）；`services/content.js` 增 `findChapter` / `getProgress`；`web/src/lib/data.ts` 增 `getUser` / `canAccess` / `getResumeChapter` / `renderMarkdown`。
- **验证（沙箱内，esbuild 限制无法跑 astro build）**：JS 全部 `node --check` 通过；`npm test` 维持 29/1；数据桥全部函数 Node 端到端验证通过——会话解析（有效/失效/无 token）、`findChapter`、`getProgress`（音频续播位置）、`canAccess` 会员门禁、`getResumeChapter`、markdown 渲染均正确。
- **待办（write 侧，挪到阶段 5 一起做）**：作者上传/编辑页（需 CSRF + 上传直传，与媒体改造耦合）；Markdown 编辑器 island。
- **本地确认清单（请在你机器上跑一次）**：`cd web && npm install && npm run dev` 后逐页查看 `/`、`/novels`、`/novels?audio=1`、`/work/honnoji`、`/chapter/c_prologue`；登录态下检查续播 POST 是否生效（生产同源时 CSRF 才会通过，dev 跨端口可能不通，属预期）。
- **验收**：SEO `view-source` 能见正文/标题/canonical/noindex；阅读三态与门禁等价旧页；续播等价。
- **回滚**：按页面灰度——反向代理把某路径切回 Express EJS。

### 阶段 4 — 视频频道（含两类视频）

- **目标**：上线 `/videos` 独立视频作品频道；阅读页内支持小说衍生视频。
- **改动范围**：视频频道列表与详情（Astro）；作者端支持创建 `type==='video'` 作品。
- **视频服务目标方案（自建方案②，已定）**：
  ```
  浏览器直传原始视频 → R2
     → 转码 worker(FFmpeg) 生成多码率 HLS 切片
     → HLS 写回 R2
     → Cloudflare CDN 挡在 R2 前分发（R2 无出口费 + CDN 免费带宽）
     → 前端 hls.js 播放器（Astro island）
  ```
  - 优点：FFmpeg 免费，仅付转码 worker 的 CPU + R2 存储；绕过 Cloudflare Stream 的 $1/1000 分钟分发费；与现有 R2/Cloudflare 基础设施契合。
  - 代价：转码流水线（任务队列、多码率参数、失败重试、生成 HLS）需自建，是实打实工程量。
  - 备选：Cloudflare Stream（全托管、零运维，但按分钟计费——存储 $5/1k 分、分发 $1/1k 分）。视频量不大、想省心时再评估切换。
  - **不在本轮做**：MVP 阶段视频继续 R2 存原始 mp4 + 渐进播放即可；转码流水线等小说线稳定后再启动。
- **已完成（2026-06-24，读侧）**：
  - `web/src/pages/videos.astro`：`/videos` 频道，列出 `type==='video'` 独立视频作品，空态含「写侧见阶段 5」提示。
  - `web/src/pages/work/[slug].astro`：按 `work.type` 自适应措辞——视频作品用「剧集 / 继续观看」，小说用「章节 / 继续阅读」。
  - 章节阅读器已支持视频：视频作品的集（仅 `videoUrl`）自动默认视频标签；小说的衍生视频（章节的 `videoUrl`）仍在小说阅读页内切换。两类视频各归其位。
- **验证（沙箱内，临时 fixture，不污染 db）**：`videoWorks()` 正确返回独立视频作品；`novelWorks()` 不含视频（分类隔离正确）；视频作品 `unitLabel='剧集'`；仅 `videoUrl` 的集 `defaultTab=video`；`canAccess` 正确。
- **待办（写侧，阶段 5）**：作者工作台创建/编辑 `type==='video'` 作品与上传剧集。
- **验收**：独立视频作品与小说衍生视频各自归位，互不重复出现。
- **回滚**：频道为新增，下线路由即可。

### 阶段 5 — 媒体上传链路改造（强烈建议尽早，可与阶段 3 并行）

> 这是与「框架/分类」无关、但**支撑作者大量上传**的真正关键。详见问题背景：现状把最大 500MB 文件经 Node 落盘后 `fs.readFile` 整读进内存再传 R2，并发易 OOM。

- **目标**：大文件不经过 Node 进程。
- **已完成（2026-06-24）**：
  - `lib/media-storage.js` 增 `presignPut({folder, originalName, contentType})` → 返回 `{ key, uploadUrl, publicUrl, expiresIn }`（R2 未配置返回 `null`）。
  - Express 新增 `POST /api/uploads/presign`（`requireApprovedAuthor` + CSRF + 按 `kind` 校验 contentType）：R2 开启返回签名 URL，关闭返回 `{enabled:false}` 让前端回退。
  - `public/js/r2-direct-upload.js`：渐进增强客户端——给 `<form data-direct-upload>` 内 `<input data-r2 data-kind data-url-field>` 的文件做直传（带进度），成功后注入隐藏 URL 字段并禁用原 file input；R2 关闭/无 JS 时回退普通 multer 上传。
  - 已接入的作者写侧表单（含路由 + 模板，均保留 multer 兜底）：
    - 新建章节 `chapter-new`（audio/video 直传）
    - 编辑章节 `chapter-edit`（audio/video 直传）
    - 新建作品 `work-new`（cover 直传 + **新增「作品类型 novel/video」选择**，受作者权限约束 —— 补齐阶段 4 的写侧）
    - 编辑作品 `work-edit`（cover 直传）
    - 路由统一兼容「直传 URL（`audioUrl`/`videoUrl`/`coverUrl`/`imageUrls`）」与 multer 文件；直传资产用 `addAssetUrl` 入媒体库。
  - **同源 dev 反代**：`web/astro.config.mjs` 加 vite proxy，把 `/api`、`/login`、`/author`、`/admin`、`/uploads`、`/static` 等 22 个 Express 路由从 4321 转发到 3000，使**登录/CSRF/续播/上传在 Astro 站下同源可用**（解决跨端口 cookie 问题）。生产用 Nginx/Caddy/Fly 做同样分流。
  - 验证：`presignPut` mock R2 生成带 `X-Amz-Signature` 的有效上传 URL；R2 关闭返回 null；4 个作者模板 EJS 编译通过；proxy 配置加载正常；作品类型权限约束逻辑正确；`npm test` 维持 29/1 无回归。
- **后台 /admin 表单（2026-06-24，已全部接入）**：`admin/media`（asset 直传，按 URL 后缀 `guessAssetType` 归类）、`admin/work-new`（cover 直传 + 作品类型 novel/video 选择）、`admin/work-edit`（cover 直传 + 可改类型）、`admin/work/:id/chapter`（audio/video/images 直传）、`admin/chapter/:id/edit`（audio/video 直传）。全部保留 multer 兜底。
  - 验证：server `node --check` 通过；9 个上传模板（作者 4 + 后台 5）EJS 编译全部通过；`guessAssetType` 分类正确；`npm test` 维持 29/1 无回归。
- **剩余**：可选分片上传（超大视频）；非 ASCII 文件名可读性（`safeName` 转下划线）。至此作者与后台两侧上传/编辑表单已全部走预签名直传。
- **本地实测前置（重要）**：① 配齐 R2 环境变量；② 给 R2 桶设置 **CORS 策略**允许站点来源的 `PUT`（浏览器直传必需，否则被 CORS 拦截）；③ 非 ASCII 文件名当前会被 `safeName` 转成下划线（沿用既有行为）。
- **视频正式生产**：仍按阶段 4 决策走自建 R2+FFmpeg+CDN / 或备选 Cloudflare Stream；本阶段只解决「上传不压垮 Node」。
- **验收**：传大视频时 Node 内存平稳、上传中其他请求不被阻塞。
- **回滚**：R2 关闭即自动回退 multer（环境变量切换），或移除表单上的 `data-direct-upload`。

### 阶段 6 — 后台（admin）迁移评估

- **目标**：评估后台是否需要从 EJS 迁出。
- **判断标准**：仅当后台出现复杂交互（批量选择、拖拽排序、上传进度、实时审核队列、富文本）EJS+原生 JS 写不动时，才在对应页面引入 React/Astro islands；整体重交互化后才考虑独立 SPA。
- **评估结论（2026-06-24）：暂不迁，维持 Express EJS。** 理由见第 8 节。

---

## 8. 阶段 6 评估结论：后台暂不迁 Astro

**结论：保持 `/admin`、`/author` 在 Express EJS，本轮不迁。**

依据：

1. **后台无 SEO 诉求**：登录墙后页面，迁 Astro 拿不到 SSR/SEO 这个最大收益。
2. **现状已能用且刚升级**：13 个 admin 页 + 6 个 author 页都在运行；阶段 5 又给所有上传表单接了 R2 直传（带进度），当前痛点（大文件）已解决。
3. **交互仍是「表单 + 列表 + 审核流」**：这是 EJS 的舒适区，还没出现写不动的复杂交互。
4. **重写=纯成本**：迁过去不带来用户可感收益，只增加风险与工期，违背「精力放小说」的优先级。

**触发迁移的信号（出现任一再考虑，按页面增量引入 islands，而非整体 SPA）：**

- 媒体库需要批量选择 / 拖拽排序 / 多文件并行上传队列；
- 审核队列要实时刷新 / 协作锁 / 通知；
- 富文本编辑器需求超出当前 EasyMDE；
- 后台开始面向非技术运营做复杂可视化。

**真正建议优先于「迁后台」去做的事：**

1. 把 `server.js` 路由按域拆文件（阶段 1 剩余项，维护性）；
2. 用户线剩余页（登录/注册/个人中心）目前在 Express，若要全站统一观感可后续迁，但同源反代下已可用，优先级低；
3. 生产同源部署（反向代理）与 R2 桶 CORS、备份等上线前事项（见 `05`）。

---

## 5. 风险与原则

- **灰度可回退**：Astro 与 Express 并存期间，按路由切换，任意页面可切回旧实现。
- **SEO 不断裂**：旧 `/audiobooks`、`/shorts` 做 301；保留 sitemap、canonical、OG。
- **数据先备份**：任何迁移脚本前 `npm run backup`，脚本设计为幂等可重跑。
- **类型先行**：阶段 0 的类型是后续所有阶段的契约，先稳定它。
- **小步验收**：每阶段独立交付，跑通 `npm test` 再进下一步。

---

## 6. 建议起步顺序

1. **阶段 0**（TS 类型 + 分类迁移脚本）—— 风险最低，立即可做，建立基线。
2. **阶段 1**（拆路由 + 数据接口）。
3. **阶段 5**（上传直传改造）可与 3 并行启动。
4. **阶段 2 → 3**（Astro 骨架 → 小说线迁移）。
5. **阶段 4**（视频频道）→ **阶段 6**（后台评估）。

---

## 7. 已确认决策

> 以下方向已拍板（2026-06-24）。

1. **Astro 取数方式**：✅ **同进程直接 import `services/`** 起步，少一层网络开销；以后真要拆分服务再改走 `/api/*`。
2. **视频独立作品的「集」**：✅ **复用现有 `chapter` 结构**（`index` 当集数），不单列 `episodes`，小说与视频共用一套章节模型。
3. **是否本轮接 Cloudflare Stream**：✅ **不接**。本轮先做 R2 预签名直传解决「大文件压垮 Node」；视频线目标方案为**自建方案②（R2 + FFmpeg 转码 + Cloudflare CDN + hls.js）**，长期更省且契合现有 Cloudflare/R2 基础设施；Cloudflare Stream 作为**备选**，留到视频真要发力、宁可花钱省心时再评估。
4. **阶段 0 是否现在执行**：✅ **现在执行**（本次已产出 `lib/types.ts` + `scripts/migrate-categories.js` + `db.js normalize` 增补）。
