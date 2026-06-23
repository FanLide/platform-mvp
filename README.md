# 内容平台 MVP（小说 · 有声 · 视频）

> 这是 `外部idea/01-03` 设计的**可运行功能原型**。技术上先用 Node + Express + JSON 存储，**零外部账号即可跑**；将来按 `02-技术架构.md` 迁到 Next.js + Postgres + 对象存储。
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
| `DATA_DIR` | 是 | Fly 上固定为 `/data`，保存 `db.json` 和 `uploads/` |
| `NODE_ENV` | 是 | Fly 上设为 `production` |
| `PORT` | 是 | Fly 上设为 `3000` |

健康检查：`GET /healthz`。

当前适合免费内测部署，不建议直接收费上线。收费前需要完成 Postgres、R2/Stream、签名媒体、会员/支付、法务页和异地备份。

## 已实现功能（MVP）

- 有声书区 / 短视频区 / 作品详情 / 章节阅读器（Markdown + 配图）
- 有声（音频）/ 短视频播放器，**进度记忆**（登录后自动续播）
- 注册 / 登录 / 退出（密码加密 + 签名 cookie）
- **第一个注册的账号自动成为管理员**
- 我的书架（收藏作品）
- 评分 + 评价（贝叶斯加权平均，防少量刷分失真，一人一作品一评）
- 访问分级：免费 / 登录可见 / 会员专属（会员=付费占位，显示"开发中"）
- 作者申请、管理员审核、作者工作台、作者上传、内容审核、已发布内容改稿审核
- 后台 `/admin`：作品/章节/媒体/作者/内容审核/改稿审核/日志/监控

## 数据与文件

- 本地数据：`data/db.json`（首次启动自动生成 + 一部演示作品）
- 本地上传媒体：`public/uploads/`
- Fly.io 生产数据：`/data/db.json`
- Fly.io 生产上传媒体：`/data/uploads/`

## 占位 / 待办（对接设计文档）

- 支付（Stripe/KOMOJU）：当前为占位按钮 → 见 `02` 支付章、`04` 合规
- 法务页（特商法表记等）：按要求暂不写 → 见 `04`
- 富文本编辑器（Tiptap）：当前用 Markdown 文本框，后续升级 → 见 `03`
- 生产化：迁 Postgres + R2/Stream + 签名媒体；是否重建 Next.js 见 `02`
- 数据分析、广告、推荐、通知邮件等：见 `03` 路线图

## 重置演示数据

删除 `data/db.json` 后重启即可（会重新生成演示作品）。
