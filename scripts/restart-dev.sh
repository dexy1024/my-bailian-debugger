#!/usr/bin/env bash

set -euo pipefail

APP_PORT="${1:-5000}"
if [ "$#" -gt 0 ]; then
  shift
fi

kill_port_process() {
  local port="$1"
  local pids
  pids="$(lsof -ti tcp:"$port" || true)"

  if [ -n "$pids" ]; then
    echo "释放端口 ${port}，占用进程: ${pids}"
    # 先温和终止，给进程一点清理时间
    kill $pids || true
    sleep 1

    local remain
    remain="$(lsof -ti tcp:"$port" || true)"
    if [ -n "$remain" ]; then
      echo "端口 ${port} 仍被占用，强制终止: ${remain}"
      kill -9 $remain || true
    fi
  else
    echo "端口 ${port} 当前空闲"
  fi
}

kill_port_process "$APP_PORT"
for p in "$@"; do
  kill_port_process "$p"
done

echo "启动 Next 开发服务，端口: $APP_PORT"
npm run dev -- --port "$APP_PORT"
