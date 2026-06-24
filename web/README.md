# web/ — Astro 前端（阶段 2 骨架）

与现有 Express（仓库根 `server.js`）**并存**的 Astro + TypeScript 前端。当前仅为骨架 + 验证页，**不接管任何线上页面**。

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

- `src/pages/index.astro` — 验证页：SSR 渲染真实小说/视频频道数据
- `src/layouts/Layout.astro` — 公共布局（头/尾，后续迁入 `views/partials` 样式）
- `src/lib/data.ts` — 数据桥（→ 仓库根 `services/content.js` + `lib/types.ts`）
- `astro.config.mjs` — `output: 'server'` + Node standalone adapter

## 下一步（阶段 3）

迁移小说线页面：`/novels` 频道、作品详情 `/work/:slug`、章节阅读器（文字/有声/视频三态 + 续播 island）。
