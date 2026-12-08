import axios from 'axios'
import { showToast } from 'vant'
import { getToken, logout } from './auth'

// 后端前缀（含 /api）：本地留空默认 /api，由 Vite proxy 转到 3000 端口；
// 前后端分开部署时在 vite-project/.env.production 里填完整地址，例如
// VITE_API_BASE_URL=https://your-backend.onrender.com/api
// 本地与线上共用同一套代码，不需要改任何请求路径。
export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/+$/, '')

// ============ 服务唤醒（免费容器闲置会休眠） ============
// 休眠时网关返回 502/503/504，浏览器常常只能看到 "Network Error"。
// 这里统一识别成「服务正在唤醒」，主动打唤醒接口并重试，避免把技术错误甩给用户。
// 冷启动实测 35 秒，官方页面口径是 60–90 秒，重试窗口按最坏情况 64 秒留。
// 真正的解法是 warmUpBackend()：页面一打开就预热，让等待和用户填表重叠。
const WAKE_RETRY_MAX = 8
const WAKE_RETRY_DELAY = 8000
const WAKE_WINDOW = Math.round((WAKE_RETRY_MAX * WAKE_RETRY_DELAY) / 1000)
const WAKE_URL = import.meta.env.VITE_WAKE_URL || ''

// 页面加载即静默唤醒。用户看首页、填注册表单的时间正好覆盖冷启动，
// 比等他点了按钮再干等 60 秒体验好得多。容器已醒时这一步是空操作。
export function warmUpBackend() {
  if (!WAKE_URL) return
  try {
    fetch(WAKE_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {})
  } catch (e) {
    // 忽略：预热失败不影响正常请求流程
  }
}

function isWakeError(error) {
  if (!error) return false
  if (error.code === 'ECONNABORTED') return true // 超时
  if (!error.response) return true // 无响应：休眠网关 / 断网
  const s = error.response.status
  return s === 502 || s === 503 || s === 504
}

let lastWakeAt = 0
function notifyWaking() {
  const now = Date.now()
  // 每一轮重试都刷新提示，让用户看到系统还在推进而不是卡死
  if (now - lastWakeAt < WAKE_RETRY_DELAY - 2000) return
  lastWakeAt = now
  // 唤醒接口本身可能因 CORS 报错，但请求已经送达，服务端会开始拉起容器
  if (WAKE_URL) {
    try {
      fetch(WAKE_URL, { method: 'POST', mode: 'no-cors', keepalive: true }).catch(() => {})
    } catch (e) {
      // 忽略：唤醒失败不影响后续重试
    }
  }
  showToast({
    message: `面试有据正在唤醒，首次打开约需 ${WAKE_WINDOW} 秒，请稍候…`,
    duration: WAKE_RETRY_DELAY + 1000,
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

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

// 响应拦截：休眠自动重试；401 清除登录态并跳登录页；其余错误转可读文案
aiRequest.interceptors.response.use(
  (res) => res.data,
  async (error) => {
    const cfg = error.config
    // 上传类请求不重试：FormData 的 body 已被消费，重发会拿到空文件
    const retryable = cfg && !(typeof FormData !== 'undefined' && cfg.data instanceof FormData)

    if (retryable && isWakeError(error)) {
      const tried = cfg._wakeRetry || 0
      if (tried < WAKE_RETRY_MAX) {
        cfg._wakeRetry = tried + 1
        notifyWaking()
        await sleep(WAKE_RETRY_DELAY)
        return aiRequest(cfg)
      }
    }

    const status = error.response?.status
    let message = error.response?.data?.message
    if (!message) {
      message = isWakeError(error)
        ? '服务正在唤醒，请等 1 分钟后重试'
        : (error.message || '网络错误')
    }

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

  // 流式请求走原生 fetch，不经过 axios 拦截器，这里单独处理休眠重试。
  // 只在「连接还没建立成功」时重试，已经吐出内容后绝不重发，避免重复回答。
  let resp = null
  for (let attempt = 0; ; attempt++) {
    const canRetry = attempt < WAKE_RETRY_MAX && !options.signal?.aborted
    try {
      resp = await fetch(`${API_BASE}/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ sessionId, message, metric }),
        signal: options.signal,
      })
      if (canRetry && [502, 503, 504].includes(resp.status)) {
        notifyWaking()
        await sleep(WAKE_RETRY_DELAY)
        continue
      }
      break
    } catch (e) {
      if (canRetry) {
        notifyWaking()
        await sleep(WAKE_RETRY_DELAY)
        continue
      }
      throw new Error('服务暂时不可用，请稍后重试')
    }
  }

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

// 简历诊断：四维规则打分（完整度 / 量化成果 / 岗位覆盖 / 表达清晰度）+ 模型点评
// 分数由后端规则计算，同一份简历同一份 JD 结果恒定；jd 传原文，后端自己结构化
export const diagnoseResume = ({ resumeText, jd = '', position = '' }) => {
  return aiRequest.post('/resume/diagnose', { resumeText, jd, position }, { timeout: 90000 })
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
