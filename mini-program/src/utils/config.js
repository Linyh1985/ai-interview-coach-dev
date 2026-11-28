// 后端地址配置：
// - 本地开发者工具联调：默认 http://127.0.0.1:3000
// - 真机预览：构建前用环境变量 VITE_API_BASE_URL 注入电脑局域网 IP（如 http://192.168.x.x:3000）
// - 上线：在小程序后台「开发设置 → 服务器域名」配置已备案 HTTPS 域名，并通过 VITE_API_BASE_URL 注入
const fallbackBase = import.meta.env.PROD
  ? 'https://your-domain.example.com'
  : 'http://127.0.0.1:3000'
export const BASE_URL = import.meta.env.VITE_API_BASE_URL || fallbackBase

export const API_PREFIX = '/api'
