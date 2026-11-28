import axios from 'axios'
import { getToken, logout } from './auth'

// 统一的后端请求实例，/api 由 Vite 代理到 3000 端口
const aiRequest = axios.create({
  baseURL: '/api',
  timeout: 10000,
  headers: { 'Content-Type': 'application/json' },
})

// 请求拦截：附加 JWT
aiRequest.interceptors.request.use((cfg) => {
  const token = getToken()
  if (token) cfg.headers.Authorization = `Bearer ${token}`
  return cfg
})

// 响应拦截：统一错误处理；401 清除登录态并跳登录页
aiRequest.interceptors.response.use(
  (res) => res.data,
  (error) => {
    const status = error.response?.status
    const message = error.response?.data?.message || error.message || '网络错误'
    if (status === 401) {
      logout()
      if (!location.pathname.startsWith('/login')) {
        location.href = '/login'
      }
    }
    return Promise.reject(new Error(message))
  },
)

// ============ 认证 ============
export const register = (payload) => aiRequest.post('/auth/register', payload)
export const login = (payload) => aiRequest.post('/auth/login', payload)
export const wechatLogin = (payload) => aiRequest.post('/auth/wechat-login', payload)
export const getProfile = () => aiRequest.get('/auth/profile')

// ============ 面试业务 ============
// 任务1：简历解析 + RAG 选题
export const analyzeResume = async (payload) => {
  return aiRequest.post('/interview/start', payload)
}

// 任务2：多轮模拟面试对话
export const chatWithAI = async ({ sessionId, message }) => {
  const res = await aiRequest.post('/chat', { sessionId, message })
  return {
    sessionId: res.sessionId,
    content: res.reply,
    type: res.type || '',
    stage: res.stage || '',
    index: res.index ?? -1,
    total: res.total || 0,
    answered: res.answered || 0,
    finished: Boolean(res.finished),
  }
}

// 任务3：评估报告
export const fetchReport = async (sessionId) => {
  return aiRequest.post('/report', { sessionId })
}

// 重置会话
export const resetSession = async (sessionId) => {
  return aiRequest.post('/reset', { sessionId })
}

// 任务4：岗位推荐
export const matchJobs = async ({ resumeText }) => {
  return aiRequest.post('/match-jobs', { resumeText })
}

// 历史场次列表 / 单场明细
export const listSessions = () => aiRequest.get('/sessions')
export const getSessionDetail = (sid) => aiRequest.get(`/sessions/${sid}`)

// 上传 PDF 简历，后端抽取纯文本返回 { text, chars, filename }
// FormData 由浏览器自动设置带 boundary 的 multipart Content-Type
export const parsePdf = (file) => {
  const form = new FormData()
  form.append('file', file)
  return aiRequest.post('/resume/parse-pdf', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}
