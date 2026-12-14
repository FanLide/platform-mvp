# 内容平台 MVP（小说 · 有声 · 视频）

> 这是 `外部idea/01-03` 设计的**可运行功能原型**。技术上先用 Node + Express，默认 JSON 存储，配置后可切到 Postgres/Supabase + Cloudflare R2。
> 支付为**占位**；特商法表记/资金決済法等法务页**暂未写**（按你的要求）。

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
- **第一个注册的账号自动成为管理员**
- 我的书架（收藏作品）
- 评分 + 评价（贝叶斯加权平均，防少量刷分失真，一人一作品一评）
- 访问分级：免费 / 登录可见 / 会员专属（会员=付费占位，显示"开发中"）
- 作者申请、管理员审核、作者工作台、作者上传、内容审核、已发布内容改稿审核
- 后台 `/admin`：作品/章节/媒体/作者/内容审核/改稿审核/日志/监控

## 数据与文件

- 本地数据：`data/db.json`（首次启动自动生成 + 一部演示作品）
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
- 法务页（特商法表记等）：按要求暂不写 → 见 `04`
- 生产化：Postgres/R2 已有适配；签名媒体、Stream、备份和正式拆表待做
- 数据分析、广告、推荐、通知邮件等：见 `03` 路线图

## 重置演示数据

删除 `data/db.json` 后重启即可（会重新生成演示作品）。
