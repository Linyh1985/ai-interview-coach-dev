# 后端镜像：Node + Express，数据库落盘到挂载目录
# 构建：docker build -t icw-backend ./shop-server
FROM node:22-alpine

WORKDIR /app

# 依赖单独一层，改代码不会触发重新安装
COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
# 容器内数据库路径，由 compose 挂载宿主机 data 目录覆盖
ENV DB_PATH=/app/data/interview.db

EXPOSE 3000

CMD ["node", "server.js"]
