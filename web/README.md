# web/ — Astro 前端（SSR 页面层）

与现有 Express（仓库根 `server.js`）**并存**的 Astro + TypeScript 前端。已实现主要展示与阅读页面；默认 `Dockerfile` 仍为纯 Express 部署，全栈部署通过 `Dockerfile.fullstack` + `Caddyfile` 将读者侧展示页路由至 Astro（`:4321`），写操作、API 与作者/管理后台仍走 Express（`:3000`）。

## 运行

```bash
cd web
npm install        # 首次：会编译 esbuild 等原生依赖
npm run dev        # 开发：http://localhost:4321
# 或
npm run build && npm start   # 生产构建 + Node standalone 运行
```

> 现有 Express 站点照常 `cd .. && npm start`（端口 3000），两者互不影响。

## 它是怎么读数据的

`src/lib/data.ts` 通过 `createRequire` 在**运行时**按真实路径加载仓库根的
`services/content.js`（CommonJS）。这样不会被 Vite 打包、`lib/db.js` 内部的
`__dirname` / 读取 `data/db.json` 等路径保持正确（即改造文档决策 1：Astro 同进程 import `services/`）。

数据源沿用现有后端：默认 `../data/db.json`；设了 `DATABASE_URL` 则走 Postgres。

## 目录

- `src/pages/index.astro` — 首页（SSR 渲染作品与频道数据）
- `src/pages/novels.astro` / `src/pages/videos.astro` — 小说 / 视频频道页
- `src/pages/work/[slug].astro` — 作品详情页
- `src/pages/chapter/[id].astro` — 章节阅读器（文字/有声/视频三态 + 进度续播，复用服务端 Markdown 消毒）
- `src/pages/library.astro` / `src/pages/history.astro` / `src/pages/login.astro` — 书架 / 阅读历史 / 登录页
- `src/components/WorkCard.astro` — 作品卡片组件
- `src/layouts/Layout.astro` — 公共布局
- `src/lib/data.ts` — 数据桥（→ 仓库根 `services/content.js`、`services/markdown.js` + `lib/types.ts`）
- `astro.config.mjs` — `output: 'server'` + Node standalone adapter
