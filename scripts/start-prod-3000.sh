#!/bin/bash

# 生产模式启动（无 HMR / 无 dev 内存自动重启，适合长时间批量打分）
PORT=3000

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

echo -e "${YELLOW}========================================${NC}"
echo -e "${YELLOW}  生产模式启动 (端口: $PORT)${NC}"
echo -e "${YELLOW}========================================${NC}"
echo ""

cd "$(dirname "$0")/.."

PID=$(lsof -ti:$PORT 2>/dev/null)
if [ -n "$PID" ]; then
  echo -e "${YELLOW}停止占用端口 $PORT 的进程: $PID${NC}"
  kill -15 $PID 2>/dev/null || true
  sleep 2
  kill -9 $(lsof -ti:$PORT 2>/dev/null) 2>/dev/null || true
fi

export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"

echo -e "${YELLOW}构建中...${NC}"
npm run build

echo -e "${GREEN}启动 next start @ http://localhost:$PORT${NC}"
npx next start --port $PORT
