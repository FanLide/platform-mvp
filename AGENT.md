# 物語ライブラリ — Agent Notes

## 项目概览

Node.js + Express + EJS 模板引擎的内容平台，支持小说/有声书/短剧三种格式。
三语（中文/日文/英文），三种角色（guest / user / admin），默认 JSON 存储可切换 Postgres。

启动：`SESSION_SECRET=dev-secret node server.js`（3000 端口）

## UI 规范

设计稿：`~/Downloads/物語ライブラリ UI (standalone).html`

### 色彩 Token（`public/styles.css` `:root`）

| 变量 | 值 | 用途 |
|---|---|---|
| `--bg` | `#0E0C0B` | 页面底色，**暖棕黑**，不是蓝黑 |
| `--panel` / `--panel2` / `--panel3` | `#1A1612` / `#241E18` / `#2E261E` | 卡片、输入框、悬停 |
| `--line` | `#352D24` | 边框、分割线，暖棕色 |
| `--gold` | `#C8922A` | **主调色**：logo、主按钮、星级、激活态 |
| `--gold-dim` | `#8A5F18` | focus 环、hover 边框 |
| `--rose` | `#9B3A5E` | 辅调色：渐变搭档、blockquote |
| `--text` | `#EDE8E0` | 正文，暖白 |
| `--muted` | `#8A8278` | 次级文字，暖灰 |

语义色（`--ok` / `--warn` / `--danger`）独立于 accent，不要混用。

### 字体规则

- **衬线**（Georgia → Hiragino Mincho ProN → Noto Serif CJK SC）：logo、页面大标题（h1 display 级别）、阅读器正文
- **无衬线**（Noto Sans SC → system-ui）：导航、标签、表单、管理后台所有 UI
- CJK 行高：正文 ≥ 1.75，阅读器 ≥ 2.1
- **不要**对中日文字加 `letter-spacing`

### 关键约束

- `.pill.FREE` / `.pill.LOGIN` / `.pill.PAID` 类名由服务端直接输出，**不能改名**
- `.reader-tab` 激活态 gold 样式由 CSS `.reader-tab.active` 处理，JS 只负责切换 class
- `.reading-progress`：3px 高度，gold→rose 渐变，fixed 定位在 `top: 58px`（nav 高度）
- 封面无图时用哈希函数按 slug 分配固定渐变（见 `index.ejs` / `work.ejs` 头部的 `_coverGrad` 函数），不要用纯灰色占位

### 主按钮规范

`.btn.primary` 是金色渐变背景（`linear-gradient(135deg, #C8922A, #A0711A)`），**文字颜色是深色 `#0E0C0B`**，不是白色。每个页面只放一个主按钮。

## 文件结构速查

```
server.js          # 所有路由（1600+ 行）
lib/db.js          # 数据层，JSON 或 Postgres 双后端
lib/auth.js        # JWT + cookie 认证
public/styles.css  # 唯一 CSS 文件，不引入外部框架
views/
  partials/        # header.ejs / footer.ejs
  admin/           # 管理后台（需 admin 角色）
  author/          # 创作者工作台（需 approved author）
```

## 国际化规范（i18n）

所有用户侧 UI 文本**必须**国际化，不能在 EJS 模板里硬编码中文或日文字符串。

### 必须使用的函数

| 场景 | 用法 | 示例 |
|---|---|---|
| 普通文本 | `t('key')` | `<%= t('btn_save') %>` |
| 带变量 | `t('key', { n: 5 })` | `<%= t('chapters_count', { n: chapters.length }) %>` |
| 含 HTML（用 `<%-`） | `<%- t('key', { n: n }) %>` | `<%- t('apply_edits_remaining', { n: editsLeft }) %>` |
| 枚举标签（genre / authorType / age 等） | `getLabel('category', value)` | `<%= getLabel('genre', g) %>` |
| 标签 Map 对象 | `L.category.key` | `<%= L.authorType.novel %>` |
| 多语言长文内容（小说正文等） | `pickLocalizedText(texts, lang)` | - |

### 新增 key 流程

1. 在 `lib/i18n.js` 的 `dict.zh`、`dict.ja`、`dict.en` 三个对象里**同时添加**。
2. 中文（`zh`）是主语言，**先写中文，再写日语和英语**。
3. 带变量的 key 用 `{varName}` 占位，例如：`'已读 {pct}%'`。

### 日语翻译要求

- 不能逐字对译中文，要符合**日语 UX 惯用表达**。
- 按钮用连体形或名词形：「保存する」→ 「保存」；「削除する」→「削除」。
- 说明文用丁寧語（ます・です体）。
- 错误提示句末用「ください」而非「してください」缩略形。
- 例：`btn_save` → `保存`（不是「保存する」），`err_password_short` → `新しいパスワードは8文字以上にしてください`。

### 豁免（不需要国际化的内容）

- 品牌名：**物語ライブラリ**、**有声**（作为 badge 文字）
- 技术名词：Markdown、Stripe、KOMOJU、Cloudflare R2
- 平台名称：Fly.io、Supabase 等
- 管理后台（`views/admin/`）：保持中文，不做多语言

### 禁止

- 在 `.ejs` 文件里直接写 `保存` / `确认` / `登録` 等中日文字符串（应改用 `t('key')`）。
- 只在 `dict.zh` 加 key 而漏掉 `dict.ja` 或 `dict.en`。

## 开发注意

- 所有改变状态的表单都有 CSRF hidden field，不要删
- 第一个注册的账号自动成为 admin
- 媒体文件默认存 `public/uploads/`，可配置 Cloudflare R2
