#!/bin/sh
# 同容器启动 Express + Astro，前面用 Caddy 做同源反代。
# 两个 Node 服务各自固定端口（避免都读 PORT 冲突）；Caddy 监听对外 $PORT。
set -e

export EXPRESS_PORT=3000
export ASTRO_PORT=4321

# Express（注意：server.js 读 PORT，这里单独给它 3000）
PORT=3000 node server.js &
EXPRESS_PID=$!

# Astro standalone（读 HOST/PORT；只绑本地，由 Caddy 对外）
HOST=127.0.0.1 PORT=4321 node web/dist/server/entry.mjs &
ASTRO_PID=$!

# 任一后端退出则整体退出，交给平台重启（MVP 级；要更稳可换 s6/supervisord）
trap 'kill $EXPRESS_PID $ASTRO_PID 2>/dev/null' TERM INT

# Caddy 前台运行，监听对外 $PORT（Fly internal_port）
exec caddy run --config /app/Caddyfile --adapter caddyfile
