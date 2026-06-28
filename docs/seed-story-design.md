# seed-story：通用作品入库脚本

> 把 `短剧/历史穿越剧/<故事名>` 下的 Markdown 章节文件，按 manifest 配置，
> 通过 HTTP 管理接口创建一个全新作品，并把章节灌入生产环境。
>
> 一次脚本 = 一个故事 + 一种语言组合。支持多语，可 dry-run。

## 适用范围

- **数据源**：本地 Markdown 章节文件（每语言一个独立目录）
- **目标系统**：platform-mvp 生产（Fly.io + Postgres/Supabase + R2）
- **触发人**：作者本人（admin 账户，admin/author 双身份）
- **不适用范围**：视频作品批量上传、音频/视频批量迁移；作品封面已支持

## 设计原则

1. **只创建、不覆盖**：每次执行先创建新作品；slug 已存在时立即失败，不修改或删除任何已有作品/章节。
2. **走 HTTP，不直写 DB**：生产用 Postgres，`db.json` 是 dev fallback。脚本走现有管理员表单接口，不写 SQL。
3. **模板驱动**：每本故事一个 `scripts/manifests/<slug>.json` 描述结构，脚本本身不绑定任何故事。
4. **路径可移植**：章节目录和封面路径允许写相对路径，统一相对 manifest 文件解析。
5. **多语言可分可合**：manifest 里 `chapters.sources.<lang>` 字段按需填；CLI `--lang` 控制灌入范围。
6. **dry-run 优先**：第一次跑新故事必先 dry-run，确认章号/标题/语言覆盖符合预期再真跑。

## 目录结构

```
platform-mvp/
  scripts/
    seed-story.mjs              # 通用入口（CLI）
    seed-story.sh               # wrapper（待补）
    lib/
      http.mjs                  # fetch 包装 + cookie jar + FormData
      auth.mjs                  # 登录 + CSRF + 抓 user.id + 按 work 列 chapter
      parser-md.mjs             # H1 切章、文件名匹配、merge/validate
    manifests/
      _template.json            # manifest 模板（带 _comment 注释）
      honnoji.json              # 故事B 本能寺信长（实例）
      bakumatsu.json            # 故事A 幕末黑船（待写）
    patches/
      server.js.patch           # server.js 4 行 patch（加 authorId/authorName 字段）
      work-edit.ejs.patch       # view 加 2 个 input
    reports/                    # 每次跑完的报告
      honnoji-2026-06-26T10-46-00Z.json
  docs/
    seed-story-design.md        # 本文档
```

## CLI

```bash
# 首次拉取代码或 package-lock.json 更新后，安装锁定版本的依赖
npm ci

# 1) Dry-run（不写生产，但会登录 + 查 authorId — 详见 "dry-run 行为"）
npm run seed:story -- scripts/manifests/honnoji.json --lang all --dry-run

# 2) 单语言真跑
node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang ja

# 3) 三语一次真跑
node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang all

# 4) 自定义并发（默认 1；不推荐 >2）
node scripts/seed-story.mjs scripts/manifests/honnoji.json --lang all --concurrency 2
```

`npm ci` 不负责上传，也不会连接业务数据库。它按照 `package-lock.json` 清理并重建 `node_modules`，确保脚本需要的 `dotenv`、可选插图功能需要的 `openai` 等依赖版本一致。通常只在首次拉取、切换分支或 lockfile 更新后执行，不需要每次上传前执行。

| 参数 | 必填 | 说明 |
|---|---|---|
| `<manifest>` | ✓ | 路径相对项目根 |
| `--lang` | ✓ | `zh` / `ja` / `en` / `all` |
| `--dry-run` | ✗ | 不发任何 POST；仍会登录 + 查 authorId |
| `--offline-dry-run` | ✗ | 完全离线（连登录都跳过；authorId 无法解析） |
| `--concurrency` | ✗ | 默认 1；>1 有 CSRF 风险见下文 |

## Manifest 字段

完整模板见 `scripts/manifests/_template.json`。核心字段：

```jsonc
{
  "work": {
    "slug": "honnoji",                  // 必填
    "title": "本能寺、化学で覆す",        // 必填
    "type": "novel",                    // novel | video
    "lang": "ja",                       // 主语言，决定 chapter.variants.text 取哪一语
    "genre": "历史穿越",
    "synopsis": "...",                  // 1 段 80-150 字
    "cover": "./covers/honnoji.jpg",    // 可选；相对 manifest，真跑时随作品上传
    "status": "serializing",            // draft | serializing | completed | unlisted
    "authorEmail": "lidefan13@gmail.com",
    "authorName": "Fence13"             // 显示用
  },

  "access": {
    "rule": "first_n_free",             // 唯一规则：前 N 章免费，后面 LOGIN
    "n": 3,
    "free": "FREE",
    "rest": "LOGIN"
  },

  "chapters": {
    "sources": {                        // 每语言独立源目录
      "zh": {
        "dir": "../../../short-videos/故事目录/zh",
        "filePattern": "^\\d+-(?:序章|第\\d+章)-中文正文定稿\\.md$",
        "h1Regex": "^#\\s*(?:序章|第\\s*(\\d+)\\s*章)　?(.*)$"
      },
      "ja": {
        "dir": "../../../short-videos/故事目录/ja",
        "filePattern": "^\\d+-(?:序章|第\\d+章)-日本語正文定稿\\.md$",
        "h1Regex": "^#\\s*(?:序章|第\\s*(\\d+)\\s*話)　?(.*)$"
      },
      "en": {
        "dir": "../../../short-videos/故事目录/en",
        "filePattern": "^\\d+-(?:序章|prologue|ch\\d+)-english-draft\\.md$",
        "h1Regex": "^#\\s*(?:序章|Chapter\\s+(\\d+)|Prologue)[:\\s　]+(.*)$"
      }
    }
  },

  "meta": {
    "defaultLang": "ja",
    "supportedLangs": ["ja", "zh", "en"],
    "concurrency": 1                   // 可省略，回落到默认 1
  }
}
```

### 章节 index / title 解析策略

| 源类型 | 策略 |
|---|---|
| 逐章定稿文件 | 文件名编号经常错位（故事B 的 `17-第2章-…` 实际是第 1 章），**永远以 H1 解析为准**。filename 只用于匹配文件本身 |
| 多章节合并文件 | 一个文件可包含多个章节 H1（如 `14-序章-第1章-…md` 同时含 序章和第一章）。脚本会切分为多章 |
| 章号数字支持 | H1 中 "第N章" 的 N 接受 ASCII 数字 (`第1章`) 和中文数字 (`第一章`、`第二十三章`)；parser 内置 1..99 中文数字转换 |
| 整书母本 | 不在本设计范围。**每语言独立目录** 是当前模型 |

### 校验规则

- 章号 0..N 必须连续无重复
- 第一章 index 必须是 0（序章）
- **每一章的主语言（`work.lang`，或 `--lang <single>` 时为该语言）必须非空**——非主语言缺失允许
- `--lang <single>` 时该语言至少要有一个文件
- 同语言内重复 index 会报错（First wins，drop 后者）

## 流程

```
1. parseArgs（解析 --lang / --dry-run / --offline(-dry-run) / --concurrency）
2. **加载 manifest**（不需要 .env）
3. 校验 manifest.meta.supportedLangs
4. parseAll(manifest, langMode):
   a. 对每个 sources.<lang> 跑 parseChapterDir
      → {chapters: [{file,index,title,body}], errors: []}
   b. 缺失目录（ENOENT）当作"该语言暂未翻译"，跳过
   c. 计算 effective primary：
      --lang <single> → 用 args.lang
      --lang all      → 用 work.lang
      （这样 --lang zh 可在 work.lang=ja 未翻译时先灌中文）
   d. mergeByIndex → [{index, title, texts:{zh?,ja?,en?}}]
   e. validateChapters：序号连续 + 第一章=0 + effective primary 逐章非空
5. projectTexts(merged, lang)  // 把 texts 投影到 --lang 范围
6. **网络阶段**（--offline-dry-run 时整个跳过）：
   a. loadEnv → {BASE_URL, ADMIN_EMAIL, ADMIN_PASSWORD}
   b. login → cookieJar
   c. getUserIdByEmail → authorId
7. if --dry-run:
   printDryRun(manifest, authorId, projected, parsed, effectivePrimary) → exit 0
8. 真跑：
   a. GET /admin/work/new 获取 CSRF
   b. POST /admin/work 创建新作品，同时上传可选封面
      - slug 已存在：HTTP 200 返回表单错误，脚本终止
      - 创建成功：Location 返回 `/admin/work/<新 id>/edit`
   c. for ch in projected (concurrency=1, 每章独立 GET CSRF):
      GET /admin/work/<新 id>/chapter/new 拿 csrf
      POST /admin/work/<新 id>/chapter
        form: title, index, access,
              text_ja, text_zh, text_en,
              audioUrl="", videoUrl=""
   d. 写报告 scripts/reports/<slug>-<ISO>.json
9. 打印 [DONE] work=<新 id> created=N failed=N elapsed=Ns
10. 提示：打开 https://www.orderinjp.com/work/<slug> 验证
```

## dry-run 行为（重要）

| 模式 | 登录 | GET /admin | GET /admin/users | 任何 POST | 说明 |
|---|:-:|:-:|:-:|:-:|---|
| 默认 | ✅ | ✅ | ✅ | ❌ | **会发起网络请求读取 authorId**，避免二次跑再登录 |
| `--offline-dry-run` | ❌ | ❌ | ❌ | ❌ | 完全离线；authorId 显示 `(unresolved — offline mode)` |

`--dry-run` 不写任何数据，但需要 `.env` 里的凭据。如果只是"想看章节解析对不对"，先用 `--offline-dry-run`；要看 authorId 是否能查到，再加 `--dry-run`。

## 并发与 CSRF 风险（Finding #4）

- 默认 `concurrency=1`（顺序执行）
- **不要 >2**：当前实现里 worker 共享同一个 cookie jar；如果服务端在 `GET /admin/work/.../chapter/new` 时刷新 CSRF token，多个 worker 之间的 token 可能互相覆盖
- 真要并发，每个 worker 必须自己维护独立 cookie jar（这是未来的工作）
- 短期建议：每章串行跑，41 章预计 30-60 秒

## 与现有系统的接口

| 步骤 | 端点 | 已有？ | 需要权限 |
|---|---|:-:|---|
| 登录 | `POST /api/auth/login` | ✅ | 无 |
| 抓 CSRF | `GET /admin` 解析 `<input name=_csrf>` | ✅ | admin |
| 查 user.id | `GET /admin/users?q=<email>` 解析 `ID: <id>` | ✅ | admin |
| 新建作品及封面 | `POST /admin/work` | ✅ | admin |
| 加 chapter | `POST /admin/work/<id>/chapter` | ✅ | admin |

## 封面

`work.cover` 留空时不上传封面；填写文件路径时支持 jpg/jpeg/png/webp/gif/avif。相对路径以 manifest 所在目录为基准。脚本使用 multipart 表单把封面和作品元数据一起提交，服务端继续沿用现有本地/R2 存储逻辑。

## 后续故事接入流程（模板复用）

1. 复制 `scripts/manifests/_template.json` → `scripts/manifests/<slug>.json`
2. 填 `work` / `chapters.sources` / `meta` 三个块；路径优先使用相对路径
3. `node scripts/seed-story.mjs scripts/manifests/<slug>.json --lang all --offline-dry-run` 看清单
4. 对照原始 MD 文件确认章号、标题、正文长度无异常
5. 改为 `--dry-run` 跑通 authorId 解析
6. 确认生产中没有同名 slug，去掉 `--dry-run` 真跑；若 slug 已存在，脚本会拒绝覆盖
7. 浏览器验证首页、详情页、章节阅读器

## 已知约束

- 故事 A（幕末黑船）目前没有 ja/en 母本 → 需要先建立 `zh/` `ja/` `en/` 目录结构
- 故事 B 序章文件名为 `14-序章-第1章-中文正文定稿.md`（"第1章" 在文件名里实为序章），H1 解析必须能识别"序章"独立成节
- 章节正文体量：单章 < 2MB，文件总数 < 200；超出需考虑 R2 直传正文
- 生产 `app_state` 单行 JSON 大小限制（Postgres jsonb 单字段 1GB），单本作品 41 章正文预估 < 1MB，远低于限制
- 音频/视频批量上传不在本脚本范围；作品封面会随新作品一起上传

## 修订历史

| 版本 | 日期 | 修订内容 |
|---|---|---|
| v1 | 2026-06-26 | 初稿：旧母本文件模型（09/10 母本） |
| v2 | 2026-06-26 | Finding 修订：每语言独立目录、cleanup 按 panel 解析、主语言逐章校验、默认并发 1、dry-run 行为明确、authorId/authorName 留空保留原值 |
| v3 | 2026-06-26 | Finding 修订 v2：cleanup 按 work.id 而非 title 匹配；effective primary 概念（--lang single 可绕开 work.lang 缺失）；同语言重复 index 报错；parser 支持一文件多章 + 中文数字章号 + 全角空格/全角冒号分隔符；--offline-dry-run 真正离线（不读 .env 不连网） |
| v4 | 2026-06-27 | 改为只创建新作品；slug 冲突即终止；移除 cleanup/覆盖逻辑；路径相对 manifest；支持随作品上传封面。 |
