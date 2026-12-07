// 模型调用日志（阶段四 4.5）
// 目的：出问题时能回答「是哪一次调用坏了、花了多久」，也能量出每个场景的成本占比
// 写日志失败绝不影响主流程：全部包在 try/catch 里
const { getDb } = require('./db')

let ready = false

function ensureTable(db) {
  if (ready) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS llm_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      scene TEXT,
      model TEXT,
      ms INTEGER,
      ok INTEGER NOT NULL DEFAULT 1,
      status TEXT,
      prompt_chars INTEGER,
      reply_chars INTEGER,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    );
    CREATE INDEX IF NOT EXISTS idx_llm_calls_scene ON llm_calls(scene);
    CREATE INDEX IF NOT EXISTS idx_llm_calls_created ON llm_calls(created_at);
  `)
  ready = true
}

function logCall({ scene, model, ms, ok, status, promptChars, replyChars, error }) {
  try {
    const db = getDb()
    ensureTable(db)
    db.prepare(
      `INSERT INTO llm_calls (scene, model, ms, ok, status, prompt_chars, reply_chars, error)
       VALUES (?,?,?,?,?,?,?,?)`,
    ).run(
      scene || 'unknown',
      model || '',
      Math.max(0, Math.round(ms || 0)),
      ok ? 1 : 0,
      status || '',
      Math.max(0, Math.round(promptChars || 0)),
      Math.max(0, Math.round(replyChars || 0)),
      error ? String(error).slice(0, 300) : '',
    )
  } catch (e) {
    // 日志失败不影响面试
  }
}

module.exports = { logCall }
