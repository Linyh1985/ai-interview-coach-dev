// 鉴权中间件（Express 版）：JWT 校验，支持必选与可选模式
const jwt = require('jsonwebtoken')
const { getDb } = require('./db')
const config = require('./config')

function loadUser(req) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return null
  try {
    const payload = jwt.verify(token, config.jwtSecret)
    const db = getDb()
    const user = db
      .prepare('SELECT id, username, nickname, avatar, role, status FROM users WHERE id = ?')
      .get(payload.uid)
    if (!user || user.status === 0) return null
    return user
  } catch (e) {
    return null
  }
}

function authRequired(req, res, next) {
  const user = loadUser(req)
  if (!user) {
    return res.status(401).json({ message: '登录已过期，请重新登录' })
  }
  req.user = user
  next()
}

function authOptional(req, res, next) {
  req.user = loadUser(req)
  next()
}

module.exports = { authRequired, authOptional }
