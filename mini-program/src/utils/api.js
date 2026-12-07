// 后端接口清单：与 shop-server 路由、H5 端 utils/ai.js 保持一致
import { get, post } from './request'
import { BASE_URL, API_PREFIX } from './config'
import { getToken, logout } from './auth'

// ============ 认证 ============
// 小程序静默登录：uni.login 拿到 code，后端换 openid 后签发自有 JWT
export const wechatLogin = (code, nickname, avatar) =>
  post('/auth/wechat-login', { code, nickname, avatar }, false)

// 账号密码登录（兜底；小程序主走静默登录）
export const login = (payload) => post('/auth/login', payload, false)

// 账号密码注册（注册成功即签发 token）
export const register = (payload) => post('/auth/register', payload, false)

export const getProfile = () => get('/auth/profile')

// ============ 面试业务 ============
// 任务1：简历解析 + RAG 选题
export const analyzeResume = (payload) => post('/interview/start', payload)

// 任务2：多轮模拟面试对话（映射后端 reply 等字段为前端常用字段）
export const chatWithAI = async ({ sessionId, message }) => {
  const res = await post('/chat', { sessionId, message })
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

// 提前结束：整场倒计时到点或用户主动结束，置 finished 后才能出报告
export const endInterview = (sessionId) => post('/interview/end', { sessionId })

// 任务3：评估报告
export const fetchReport = (sessionId) => post('/report', { sessionId })

// 重置会话
export const resetSession = (sessionId) => post('/reset', { sessionId })

// 岗位推荐
export const matchJobs = ({ resumeText }) => post('/match-jobs', { resumeText })

// 上传 PDF 简历，后端抽取纯文本返回 { text, chars, filename }
export const parsePdf = (filePath) =>
  new Promise((resolve, reject) => {
    const token = getToken()
    uni.uploadFile({
      url: `${BASE_URL}${API_PREFIX}/resume/parse-pdf`,
      filePath,
      name: 'file',
      header: token ? { Authorization: `Bearer ${token}` } : {},
      timeout: 20000,
      success: (res) => {
        const status = res.statusCode
        let body = {}
        try { body = JSON.parse(res.data || '{}') } catch (_) { /* 非 JSON 响应 */ }
        if (status === 401) {
          logout()
          uni.reLaunch({ url: '/pages/login/index' })
          reject(new Error(body.message || '登录已过期，请重新登录'))
          return
        }
        if (status < 200 || status >= 300) {
          reject(new Error(body.message || `上传失败（${status}）`))
          return
        }
        resolve(body)
      },
      fail: (err) => reject(new Error(err.errMsg || '网络连接失败，请检查后端服务')),
    })
  })

// 历史场次列表 / 单场明细
export const listSessions = () => get('/sessions')
export const getSessionDetail = (sid) => get(`/sessions/${sid}`)
