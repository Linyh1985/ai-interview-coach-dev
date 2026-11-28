// 鉴权中间件（Express 版）：JWT 校验，支持必选与可选模式
const jwt = require('jsonwebtoken')
const { getDb } = require('./db')
const config = require('./config')

// 返回 { user, reason }：reason 区分「缺少凭证」与「凭证失效/过期」
function loadUser(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return { user: null, reason: 'missing' }
  try {
    const payload = jwt.verify(token, config.jwtSecret)
    const db = getDb()
    const user = db
      .prepare('SELECT id, username, nickname, avatar, role, status FROM users WHERE id = ?')
      .get(payload.uid)
    if (!user || user.status === 0) return { user: null, reason: 'invalid' }
    return { user }
  } catch (e) {
    return { user: null, reason: 'invalid' }
  }
}

function authRequired(req, res, next) {
  const { user, reason } = loadUser(req)
  if (!user) {
    const message = reason === 'missing' ? '请先登录' : '登录已过期，请重新登录'
    return res.status(401).json({ message })
  }
  req.user = user
  next()
}

function authOptional(req, res, next) {
  req.user = loadUser(req).user
  next()
}

module.exports = { authRequired, authOptional }
