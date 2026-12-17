# 内容平台 MVP（小说 · 有声 · 视频）

> 这是 `外部idea/01-03` 设计的**可运行功能原型**。技术上先用 Node + Express，默认 JSON 存储，配置后可切到 Postgres/Supabase + Cloudflare R2。
> 支付为**占位**；日文法务页为草案，不可作为正式披露或条款使用。

## 怎么运行

```bash
cd platform-mvp
npm install
npm start
# 打开 http://localhost:3000
```

## 内测部署（Fly.io）

当前代码已补齐 Fly.io 部署文件：

- `Dockerfile`
- `fly.toml`
- `.dockerignore`

首次部署前需要改 `fly.toml` 里的应用名：

```toml
app = "platform-mvp-inner-test" # 改成你的 Fly 全局唯一 app 名
```

然后执行：

```bash
fly auth login
fly launch --no-deploy
fly volumes create appdata --region nrt --size 1
fly secrets set \
  SESSION_SECRET="$(openssl rand -hex 32)" \
  BASE_URL="https://你的-app-name.fly.dev" \
  NODE_ENV="production"
fly deploy
fly open
```

生产环境变量：

| 变量 | 必填 | 说明 |
|---|---:|---|
| `SESSION_SECRET` | 是 | JWT 签名密钥；生产环境未设置会拒绝启动 |
| `BASE_URL` | 是 | sitemap、OG、重置密码链接使用的站点 URL |
| `DATA_DIR` | 是 | Fly 上固定为 `/data`，默认保存 `db.json` 和 `uploads/` |
| `NODE_ENV` | 是 | Fly 上设为 `production` |
| `PORT` | 是 | Fly 上设为 `3000` |
| `DATABASE_URL` | 否 | Supabase/Postgres 连接串；设置后用 Postgres `app_state` 替代 `db.json` |
| `DATABASE_SSL` | 否 | 默认 `true`；本地 Postgres 可设 `false` |
| `ADMIN_SETUP_TOKEN` | 仅生产空库首注册 | 运营方生成的至少 32 字符的随机口令；创建管理员后可移除 |
| `DISABLE_DEMO_CONTENT` | 否 | 默认 `false`；设为 `true` 后跳过演示播种，并在启动时清理未改作运营内容的内置样例 |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET` / `R2_PUBLIC_BASE_URL` | 否 | 全部设置后图片、音频、封面上传到 Cloudflare R2 |
| `R2_STORE_VIDEO` | 否 | 默认 `false`；设 `true` 后视频也可先存 R2，后续可替换成 Cloudflare Stream |
| `RESEND_API_KEY` / `MAIL_FROM` | 否 | 推荐；设置后注册验证邮件优先走 Resend 发信 |
| `CLOUDFLARE_EMAIL_ACCOUNT_ID` / `CLOUDFLARE_EMAIL_API_TOKEN` / `MAIL_FROM` | 否 | 备选（未设 `RESEND_API_KEY` 时生效）；全部设置后走 Cloudflare Email Service；均未设置时写入通知日志 |

健康检查：`GET /healthz`。

当前适合免费内测部署。收费前还需要完成签名媒体、会员/支付、法务页和异地备份；视频正式生产建议接 Cloudflare Stream。

## 已实现功能（MVP）

- 有声书区 / 短视频区 / 作品详情 / 章节阅读器（Markdown + 配图）
- 有声（音频）/ 短视频播放器，**进度记忆**（登录后自动续播）
- 注册 / 登录 / 退出（密码加密 + 签名 cookie）
- 注册邮箱验证：默认写入通知日志；配置后可接 Resend（优先）或 Cloudflare Email Service 发信
- 空库首次访问 `/register` 引导创建管理员；完成后自动切换为普通注册
- 公共页脚提供[特商法表记](/legal/tokushoho)、[利用規約](/legal/terms)、[プライバシーポリシー](/legal/privacy) 日文草案
- 我的书架（收藏作品）
- 评分 + 评价（贝叶斯加权平均，防少量刷分失真，一人一作品一评）
- 访问分级：免费 / 登录可见 / 会员专属（会员=付费占位，显示"开发中"）
- 作者申请、管理员审核、作者工作台、作者上传、内容审核、已发布内容改稿审核
- 后台 `/admin`：作品/章节/媒体/作者/内容审核/改稿审核/日志/监控

## 首次设置管理员

1. 生产空库在启动前配置 `ADMIN_SETUP_TOKEN`：使用密码管理器生成至少 32 字符的随机口令，通过私密环境配置注入。未配置时不开放首注册。仅限不对外暴露的本地开发可不配置口令。
2. 打开 `/register`，填写管理员自己的邮箱、密码和初始化口令。创建账号后验证邮箱，再进入 `/admin`。
3. 首次设置请只启动一个 Express 实例。账号创建后，普通注册无需口令；可移除初始化口令并重启。

## 数据与文件

- 本地数据：`data/db.json`（首次启动自动生成，默认包含一部演示作品）
- 本地上传媒体：`public/uploads/`
- Fly.io 内测数据：`/data/db.json`
- Fly.io 内测上传媒体：`/data/uploads/`
- 生产化数据：设置 `DATABASE_URL` 后写入 Postgres/Supabase 的 `app_state` 表
- 生产化媒体：设置 R2 环境变量后，图片、音频、封面写入 R2；视频默认仍走本地，设置 `R2_STORE_VIDEO=true` 可临时写入 R2

### 从 JSON 迁到 Postgres/Supabase

```bash
DATABASE_URL="postgres://..." npm run migrate:postgres -- /path/to/db.json
```

Fly 上可先备份 `/data/db.json`，再导入 Supabase/Postgres。导入完成后给 Fly 设置 `DATABASE_URL` 等变量并重新部署。

## 占位 / 待办（对接设计文档）

- 支付（Stripe/KOMOJU）：当前为占位按钮 → 见 `02` 支付章、`04` 合规
- 法务草案上线前：补齐运营者和联络信息、确认适用条款及个人数据处理政策，并完成专业审核 → 见 `04`
- 生产化：Postgres/R2 已有适配；签名媒体、Stream、备份和正式拆表待做
- 数据分析、广告、推荐、通知邮件等：见 `03` 路线图

## 清理内置演示内容

如需从空作品库开始，或移除已有的内置演示，请设 `DISABLE_DEMO_CONTENT=true` 后重启。对已有数据库，先备份：此开关会移除仍为内置样例的作品、章节及其书架、评价、关注和阅读进度等关联记录。独立创建的作品、已编辑或认领的演示作品、用户账号、上传文件和站点配置不受影响。

关闭开关不会恢复已经清理的内容；如需恢复，请使用备份。
