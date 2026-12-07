// SQLite 数据库（sql.js 纯 WASM 实现，免编译，开箱即用）
// 说明：本项目后端为 CommonJS，sql.js 初始化是异步的，因此先 initDatabase() 拿到 db，
// 之后通过 getDb() 访问；写操作防抖落盘到本地文件，进程退出时兜底写一次。
const initSqlJs = require('sql.js')
const fs = require('fs')
const path = require('path')
const config = require('./config')

// 持久化文件路径以 config 为准（DB_PATH 环境变量可覆盖）
const dbPath = path.resolve(config.dbPath)
const dataDir = path.dirname(dbPath)
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true })

let rawDb = null
let dbWrapper = null
let saveTimer = null

// ============ better-sqlite3 兼容包装层 ============
class Statement {
  constructor(db, sql) {
    this._db = db
    this._sql = sql
    this._stmt = db.prepare(sql)
  }

  run(...params) {
    this._stmt.bind(params)
    this._stmt.step()
    this._stmt.reset()
    const r = this._db.exec('SELECT last_insert_rowid() AS id, changes() AS c')
    const lastId = (r[0] && r[0].values[0][0]) || 0
    const changes = (r[0] && r[0].values[0][1]) || 0
    saveDb()
    return { lastInsertRowid: lastId, changes }
  }

  get(...params) {
    this._stmt.bind(params)
    const row = this._stmt.step() ? this._stmt.getAsObject() : undefined
    this._stmt.reset()
    return row
  }

  all(...params) {
    this._stmt.bind(params)
    const rows = []
    while (this._stmt.step()) rows.push(this._stmt.getAsObject())
    this._stmt.reset()
    return rows
  }
}

class DBWrapper {
  constructor(sqliteDb) {
    this._db = sqliteDb
  }

  exec(sql) {
    this._db.exec(sql)
    saveDb()
  }

  prepare(sql) {
    return new Statement(this._db, sql)
  }

  pragma() {
    /* sql.js 不支持 WAL，忽略 */
  }
}

// 持久化（防抖：合并短时间内的多次写入）
function saveDb() {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      const data = rawDb.export()
      fs.writeFileSync(dbPath, Buffer.from(data))
    } catch (e) {
      console.error('[DB] 落盘失败：', e.message)
    }
  }, 200)
}

function persistNow() {
  try {
    if (rawDb) fs.writeFileSync(dbPath, Buffer.from(rawDb.export()))
  } catch (e) {
    console.error('[DB] 退出兜底落盘失败：', e.message)
  }
}

// ============ 建表 ============
function createTables(sqliteDb) {
  // 建表 DDL 不触发业务落盘：避免只读初始化进程把副本防抖写回主库
  sqliteDb.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE,
      password_hash TEXT,
      nickname TEXT,
      avatar TEXT,
      wechat_openid TEXT,
      role INTEGER NOT NULL DEFAULT 0,
      status INTEGER NOT NULL DEFAULT 1,
      last_login_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );

    CREATE TABLE IF NOT EXISTS resumes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      position TEXT,
      raw_text TEXT,
      profile_json TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_resumes_user ON resumes(user_id);

    CREATE TABLE IF NOT EXISTS interview_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL UNIQUE,
      user_id INTEGER NOT NULL,
      resume_id INTEGER,
      position TEXT,
      bank_json TEXT,
      retrieved_json TEXT,
      degraded INTEGER NOT NULL DEFAULT 0,
      state_json TEXT,
      scores_json TEXT,
      weaknesses_json TEXT,
      plan_json TEXT,
      summary TEXT,
      comparison_json TEXT,
      finished INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      finished_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON interview_sessions(user_id);

    CREATE TABLE IF NOT EXISTS interview_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      type TEXT,
      stage TEXT,
      content TEXT,
      is_follow_up INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_messages_session ON interview_messages(session_id);

    CREATE TABLE IF NOT EXISTS user_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL UNIQUE,
      weak_dimensions TEXT NOT NULL DEFAULT '{}',
      missing_keywords TEXT NOT NULL DEFAULT '{}',
      positions TEXT NOT NULL DEFAULT '[]',
      sessions_count INTEGER NOT NULL DEFAULT 0,
      last_scores TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_profiles_user ON user_profiles(user_id);
  `)

  // 旧库兼容：CREATE TABLE IF NOT EXISTS 不会给已有表补列，这里检测后 ALTER 补齐
  const info = sqliteDb.exec('PRAGMA table_info(interview_sessions)')
  const cols = ((info[0] && info[0].values) || []).map((r) => r[1])
  if (!cols.includes('comparison_json')) {
    sqliteDb.exec('ALTER TABLE interview_sessions ADD COLUMN comparison_json TEXT')
  }
}

// ============ 初始化入口（异步） ============
async function initDatabase() {
  const SQL = await initSqlJs({
    locateFile: (f) => path.join(__dirname, 'node_modules/sql.js/dist/', f),
  })

  if (fs.existsSync(dbPath)) {
    rawDb = new SQL.Database(fs.readFileSync(dbPath))
  } else {
    rawDb = new SQL.Database()
  }

  dbWrapper = new DBWrapper(rawDb)
  createTables(rawDb)

  process.on('exit', persistNow)
  process.on('SIGINT', () => {
    persistNow()
    process.exit()
  })

  console.log('[DB] sql.js SQLite 初始化完成：', dbPath)
  return dbWrapper
}

function getDb() {
  if (!dbWrapper) throw new Error('数据库尚未初始化，请先调用 initDatabase()')
  return dbWrapper
}

// 运维导出：返回当前内存库的二进制快照（标准 SQLite 文件，本地可直接打开）
// 免费容器重建会重置文件系统，必须定期拉到容器外才算真正备份
function exportDb() {
  if (!rawDb) throw new Error('数据库尚未初始化')
  return Buffer.from(rawDb.export())
}

module.exports = { initDatabase, getDb, exportDb }
