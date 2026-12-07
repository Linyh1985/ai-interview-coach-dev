import axios from 'axios'
import { getToken, logout } from './auth'

// 后端前缀（含 /api）：本地留空默认 /api，由 Vite proxy 转到 3000 端口；
// 前后端分开部署时在 vite-project/.env.production 里填完整地址，例如
// VITE_API_BASE_URL=https://your-backend.onrender.com/api
// 本地与线上共用同一套代码，不需要改任何请求路径。
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '')

// 统一的后端请求实例
const aiRequest = axios.create({
  baseURL: API_BASE,
  timeout: 60000,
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

// 整场时间到 / 主动结束：提前收尾，报告仍可正常生成
export const endInterview = (sessionId) => aiRequest.post('/interview/end', { sessionId })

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

// 任务2（流式）：边接收边渲染。返回结构与 chatWithAI 一致，调用方不必区分两种模式。
// axios 不支持流式响应，这里用原生 fetch 读 ReadableStream，按 SSE 的空行切分事件。
export const chatWithAIStream = async ({ sessionId, message, metric }, handlers = {}, options = {}) => {
  const token = getToken()
  const resp = await fetch(`${API_BASE}/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ sessionId, message, metric }),
    signal: options.signal,
  })

  // 与 axios 拦截器保持一致的登录态处理
  if (resp.status === 401) {
    logout()
    if (!location.pathname.startsWith('/login')) {
      location.href = '/login'
    }
    throw new Error('登录已过期，请重新登录')
  }

  if (!resp.ok || !resp.body) {
    let msg = `请求失败（${resp.status}）`
    try {
      const data = await resp.json()
      if (data && data.message) msg = data.message
    } catch (e) {
      // 非 JSON 响应，保留默认文案
    }
    throw new Error(msg)
  }

  const reader = resp.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''
  let pushed = ''
  let result = null

  const dispatch = (raw) => {
    const lines = raw.split('\n')
    let event = 'message'
    const dataLines = []
    for (const line of lines) {
      if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim())
    }
    if (!dataLines.length) return
    let data = null
    try {
      data = JSON.parse(dataLines.join('\n'))
    } catch (e) {
      return
    }

    if (event === 'meta') {
      if (handlers.onMeta) handlers.onMeta(data)
    } else if (event === 'delta') {
      pushed += data.text || ''
      if (handlers.onDelta) handlers.onDelta(data.text || '', pushed)
    } else if (event === 'done') {
      result = data
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const raw = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      dispatch(raw)
    }
  }
  if (buffer.trim()) dispatch(buffer)

  // 连接被中途掐断：已经收到的内容照常展示，不让用户白等一场
  if (!result) {
    if (pushed) {
      return {
        sessionId,
        content: pushed,
        type: '',
        stage: '',
        index: -1,
        total: 0,
        answered: 0,
        finished: false,
      }
    }
    throw new Error('连接中断，请重试')
  }

  return {
    sessionId: result.sessionId || sessionId,
    content: result.reply || pushed,
    type: result.type || '',
    stage: result.stage || '',
    index: result.index ?? -1,
    total: result.total || 0,
    answered: result.answered || 0,
    finished: Boolean(result.finished),
  }
}

// 任务3：评估报告
export const fetchReport = async (sessionId) => {
  return aiRequest.post('/report', { sessionId })
}

// 逐题复盘（参考答法 + 遗漏要点）：首次生成要让模型逐题写，单独放宽超时，
// 失败不影响已展示的总分报告，页面按空态提示重试
export const fetchReportReviews = async (sessionId) => {
  return aiRequest.post('/report/reviews', { sessionId }, { timeout: 90000 })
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

// 上传一条作答录音换取转写文本。后端未配置 ASR 或调用失败时返回空 text
// 与 degraded=true，调用方据此回退到浏览器识别结果，不阻断答题
export const transcribeAudio = (blob, filename = 'answer.webm') => {
  const form = new FormData()
  form.append('audio', blob, filename)
  return aiRequest.post('/asr/transcribe', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 25000,
  })
}

// 上传 PDF 简历，后端抽取纯文本返回 { text, chars, filename }
// FormData 由浏览器自动设置带 boundary 的 multipart Content-Type
export const parsePdf = (file) => {
  const form = new FormData()
  form.append('file', file)
  return aiRequest.post('/resume/parse-pdf', form, {
    headers: { 'Content-Type': 'multipart/form-data' },
  })
}
