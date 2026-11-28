// 登录态本地存储（小程序用 uni.storage；与 H5 的 localStorage 等价）
const TOKEN_KEY = 'interview_token'
const USER_KEY = 'interview_user'

export function getToken() {
  return uni.getStorageSync(TOKEN_KEY) || ''
}

export function getUser() {
  try {
    const raw = uni.getStorageSync(USER_KEY)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function setLogin(token, user) {
  uni.setStorageSync(TOKEN_KEY, token || '')
  uni.setStorageSync(USER_KEY, JSON.stringify(user || null))
}

// 退出登录：清理登录态 + 业务缓存
const BUSINESS_KEYS = [
  'interview_session_id',
  'interview_profile',
  'interview_chat_history',
  'interview_progress',
  'interview_metrics',
]

export function logout() {
  uni.removeStorageSync(TOKEN_KEY)
  uni.removeStorageSync(USER_KEY)
  BUSINESS_KEYS.forEach((k) => uni.removeStorageSync(k))
}

export function isLogin() {
  return Boolean(getToken())
}
