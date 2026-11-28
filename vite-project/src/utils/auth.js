// 登录态本地存取（H5 用 localStorage；小程序阶段替换为 wx.storage）
const TOKEN_KEY = 'interview_token'
const USER_KEY = 'interview_user'

export function getToken() {
  return localStorage.getItem(TOKEN_KEY) || ''
}

export function getUser() {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null')
  } catch {
    return null
  }
}

export function setLogin(token, user) {
  localStorage.setItem(TOKEN_KEY, token || '')
  localStorage.setItem(USER_KEY, JSON.stringify(user || null))
}

// 退出登录时一并清理业务会话缓存，避免换号后残留旧数据
const BUSINESS_KEYS = [
  'interview_session_id',
  'interview_profile',
  'interview_chat_history',
  'interview_progress',
  'interview_metrics',
]

export function logout() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  BUSINESS_KEYS.forEach((k) => localStorage.removeItem(k))
}

export function isLogin() {
  return Boolean(getToken())
}
