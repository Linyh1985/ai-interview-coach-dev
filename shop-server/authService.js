// 用户认证服务：注册 / 密码登录 / 微信登录 / 资料查询
const bcryptjs = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { getDb } = require('./db')
const config = require('./config')

const hashPassword = (password) => bcryptjs.hashSync(password, 10)
const signToken = (user) =>
  jwt.sign({ uid: user.id, username: user.username, role: user.role }, config.jwtSecret, {
    expiresIn: config.jwtExpire,
  })

const publicUser = (u) => ({
  id: u.id,
  username: u.username,
  nickname: u.nickname,
  avatar: u.avatar,
  role: u.role,
})

// 用户名密码注册（H5 端可选；小程序走静默登录不需要注册）
function register(username, password, nickname) {
  const name = String(username || '').trim()
  const pwd = String(password || '')
  if (name.length < 3 || name.length > 32) throw new Error('用户名长度需 3-32 位')
  if (pwd.length < 6) throw new Error('密码长度需至少 6 位')

  const db = getDb()
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(name)
  if (exists) throw new Error('用户名已被注册')

  const info = db
    .prepare(
      'INSERT INTO users (username, password_hash, nickname, role, status) VALUES (?,?,?,?,1)',
    )
    .run(name, hashPassword(pwd), nickname || name, 0)

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)
  return { token: signToken(user), user: publicUser(user) }
}

// 用户名密码登录
function login(username, password) {
  const db = getDb()
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(String(username || '').trim())
  if (!user) throw new Error('用户名或密码错误')
  if (user.status === 0) throw new Error('账号已被禁用')

  const ok = bcryptjs.compareSync(String(password || ''), user.password_hash || '')
  if (!ok) throw new Error('用户名或密码错误')

  db.prepare("UPDATE users SET last_login_at=datetime('now','localtime') WHERE id=?").run(user.id)
  return { token: signToken(user), user: publicUser(user) }
}

// 用微信 code 换取 openid（阶段 4 接真实小程序；未配置 AppID 时走开发 mock）
async function exchangeWechatOpenid(code) {
  if (!config.wechat.appId || !config.wechat.appSecret) {
    // 开发模式：code 直接作为 mock openid，便于本地联调
    return { openid: `mock_${code}`, nickname: null, avatar: null }
  }
  const url =
    'https://api.weixin.qq.com/sns/jscode2session' +
    `?appid=${config.wechat.appId}&secret=${config.wechat.appSecret}` +
    `&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`
  const res = await fetch(url)
  const data = await res.json()
  if (!data.openid) throw new Error(`微信登录失败：${data.errmsg || '未知错误'}`)
  return { openid: data.openid, nickname: null, avatar: null }
}

// 微信静默登录：openid 查用户，没有则自动建号，签发自有 JWT
async function loginByWechat(code, nickname, avatar) {
  const { openid } = await exchangeWechatOpenid(code)
  const db = getDb()

  let user = db.prepare('SELECT * FROM users WHERE wechat_openid = ?').get(openid)
  if (!user) {
    const randomPwd = require('crypto').randomBytes(16).toString('hex')
    const username = `wx_${openid.slice(-8)}`
    const info = db
      .prepare(
        'INSERT INTO users (username, password_hash, nickname, avatar, wechat_openid, role, status) VALUES (?,?,?,?,?,?,1)',
      )
      .run(username, hashPassword(randomPwd), nickname || `微信用户${openid.slice(-4)}`, avatar || null, openid, 0)
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid)
  } else {
    if (user.status === 0) throw new Error('账号已被禁用')
    db.prepare(
      "UPDATE users SET nickname=COALESCE(?,nickname), avatar=COALESCE(?,avatar), last_login_at=datetime('now','localtime') WHERE id=?",
    ).run(nickname || null, avatar || null, user.id)
  }

  return { token: signToken(user), user: publicUser(user) }
}

function getUserProfile(userId) {
  const db = getDb()
  return db
    .prepare(
      'SELECT id, username, nickname, avatar, wechat_openid, role, last_login_at, created_at FROM users WHERE id=?',
    )
    .get(userId)
}

module.exports = { register, login, loginByWechat, getUserProfile }
