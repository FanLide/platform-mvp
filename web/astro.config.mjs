import { defineConfig } from 'astro/config';
import node from '@astrojs/node';

// 阶段 2/5：与现有 Express 并存的 Astro。
// output: 'server' + Node standalone adapter，页面按请求 SSR，
// 通过 services/ 读取真实数据（见 src/lib/data.ts）。
//
// 开发期反向代理（dev proxy）：把 Express 独有的路由从 4321 转发到 3000，
// 使浏览器看到的是「同一个源」——登录/注册、CSRF、续播、上传、作者/管理后台
// 因此都能正常工作；Astro 只负责页面路由（/ /novels /videos /work /chapter）。
// 生产环境用真正的反向代理（Nginx/Caddy/Fly）做同样的路径分流（见 05 部署文档）。
const EXPRESS = 'http://localhost:3000';
const p = { target: EXPRESS, changeOrigin: true };
// 前缀匹配：这些 Express 路由整体转发到 3000
// 注意：/login 由 Astro 渲染（GET），登录提交走 /api/auth/login（属 /api，仍代理到 Express）。
const expressPaths = [
  '/api', '/uploads', '/static', '/vendor',
  '/logout', '/register',
  '/verify-email', '/email-verification', '/forgot-password', '/reset-password',
  '/profile', '/creator', '/payment',
  '/author', '/admin',
  '/legal',
  '/healthz', '/robots.txt', '/sitemap.xml', '/setlang',
];
// 正则匹配：Astro 拥有 /library /history /work/:slug（展示页），
// 但它们下面的「写操作」子路径仍要转发给 Express。
// vite 把以 ^ 开头的 key 当作 RegExp。
const regexPaths = {
  '^/library/': p,              // 收藏 add/remove（POST /library/:workId[/remove]）
  '^/work/[^/]+/review$': p,    // 提交评价（POST /work/:id/review）
};
const proxy = { ...Object.fromEntries(expressPaths.map((path) => [path, p])), ...regexPaths };

export default defineConfig({
  output: 'server',
  adapter: node({ mode: 'standalone' }),
  server: { port: 4321 },
  vite: {
    server: {
      fs: { allow: ['..'] }, // 允许访问仓库根的共享代码（lib/、services/）
      proxy,
    },
  },
});
