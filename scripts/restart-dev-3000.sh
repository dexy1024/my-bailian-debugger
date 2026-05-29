#!/bin/bash

# 固定端口 3000 的重启脚本
PORT=3000

# 颜色定义
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo -e "${YELLOW}========================================${NC}"
echo -e "${YELLOW}  重启 Next.js 开发服务器 (端口: $PORT)${NC}"
echo -e "${YELLOW}========================================${NC}"
echo ""

# 1. 查找并停止占用 3000 端口的进程
echo -e "${YELLOW}[1/3] 检查并停止占用端口 $PORT 的进程...${NC}"
PID=$(lsof -ti:$PORT 2>/dev/null)
if [ -n "$PID" ]; then
    echo "  发现进程 PID: $PID，正在停止..."
    kill -15 $PID 2>/dev/null
    sleep 2
    # 强制终止如果还在
    if kill -0 $PID 2>/dev/null; then
        echo "  进程未响应，强制终止..."
        kill -9 $PID 2>/dev/null
        sleep 1
    fi
    echo -e "  ${GREEN}✓ 端口 $PORT 已释放${NC}"
else
    echo -e "  ${GREEN}✓ 端口 $PORT 当前空闲${NC}"
fi
echo ""

# 2. 清理 Next.js 缓存（可选但推荐）
echo -e "${YELLOW}[2/3] 清理开发缓存...${NC}"
cd "$(dirname "$0")/.."
rm -rf .next/cache 2>/dev/null
echo -e "  ${GREEN}✓ 缓存清理完成${NC}"
echo ""

# 3. 启动开发服务器
echo -e "${YELLOW}[3/3] 启动 Next.js 开发服务器...${NC}"
echo -e "  ${GREEN}服务将在 http://localhost:$PORT 启动${NC}"
echo -e "  ${GREEN}Node 堆内存上限: 8192MB（降低批量打分时的自动重启）${NC}"
echo ""

export NODE_OPTIONS="${NODE_OPTIONS:-} --max-old-space-size=8192"

npm run dev -- --port $PORT
