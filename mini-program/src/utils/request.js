// 统一请求封装：基于 uni.request，自动带 JWT，401 清态跳登录
import { BASE_URL, API_PREFIX } from './config'
import { getToken, logout } from './auth'

function request(method, url, data = {}, auth = true) {
  return new Promise((resolve, reject) => {
    const header = { 'Content-Type': 'application/json' }
    const token = getToken()
    if (auth && token) header.Authorization = `Bearer ${token}`

    uni.request({
      url: `${BASE_URL}${API_PREFIX}${url}`,
      method,
      data,
      header,
      timeout: 30000,
      success: (res) => {
        const status = res.statusCode
        const body = res.data || {}

        if (status === 401) {
          logout()
          uni.reLaunch({ url: '/pages/login/index' })
          reject(new Error(body.message || '登录已过期，请重新登录'))
          return
        }
        if (status < 200 || status >= 300) {
          reject(new Error(body.message || `请求失败（${status}）`))
          return
        }
        resolve(body)
      },
      fail: (err) => {
        reject(new Error(err.errMsg || '网络连接失败，请检查后端服务'))
      },
    })
  })
}

export const get = (url, data, auth = true) => request('GET', url, data, auth)
export const post = (url, data, auth = true) => request('POST', url, data, auth)
