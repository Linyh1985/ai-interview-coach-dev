# 整仓构建用：Dockerfile 放在仓库根，便于 PaaS 平台自动识别后端
# 实际代码在 shop-server/，构建上下文为仓库根
FROM node:22-alpine

WORKDIR /app

# 依赖单独一层，改代码不触发重装
COPY shop-server/package*.json ./
RUN npm ci --omit=dev

COPY shop-server/ ./

ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/data/interview.db

RUN mkdir -p /app/data

EXPOSE 3000

CMD ["node", "server.js"]
