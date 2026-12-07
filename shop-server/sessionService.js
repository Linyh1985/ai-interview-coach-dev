// 面试会话 / 简历 / 问答明细 / 报告的落库与查询
const { getDb } = require('./db')

const parseJson = (text, fallback) => {
  if (!text) return fallback
  try {
    return JSON.parse(text)
  } catch (e) {
    return fallback
  }
}

// 保存简历档案，返回 resumeId
function saveResume({ userId, position, rawText, profile }) {
  const db = getDb()
  const info = db
    .prepare(
      'INSERT INTO resumes (user_id, position, raw_text, profile_json) VALUES (?,?,?,?)',
    )
    .run(userId, position || '', rawText || '', JSON.stringify(profile || {}))
  return info.lastInsertRowid
}

// 按 resumeId 取简历原文：报告阶段做岗位匹配需要原文做证据校验
function getResumeRaw(resumeId) {
  if (resumeId == null) return ''
  const row = getDb().prepare('SELECT raw_text FROM resumes WHERE id=?').get(resumeId)
  return (row && row.raw_text) || ''
}

// 创建面试会话
function createSession({ userId, resumeId, position, sid, bank, retrieved, degraded, state }) {
  const db = getDb()
  db.prepare(
    `INSERT INTO interview_sessions
      (session_id, user_id, resume_id, position, bank_json, retrieved_json, degraded, state_json, finished)
     VALUES (?,?,?,?,?,?,?,?,0)`,
  ).run(
    sid,
    userId,
    resumeId || null,
    position || '',
    JSON.stringify(bank || []),
    JSON.stringify(retrieved || []),
    degraded ? 1 : 0,
    JSON.stringify(state || {}),
  )
}

// 按 sessionId + 用户归属查询会话
function getSession(sid, userId) {
  const db = getDb()
  const row = db
    .prepare('SELECT * FROM interview_sessions WHERE session_id = ? AND user_id = ?')
    .get(sid, userId)
  if (!row) return null
  return {
    ...row,
    bank: parseJson(row.bank_json, []),
    retrieved: parseJson(row.retrieved_json, []),
    state: parseJson(row.state_json, {}),
    scores: parseJson(row.scores_json, null),
    weaknesses: parseJson(row.weaknesses_json, []),
    plan: parseJson(row.plan_json, []),
    comparison: parseJson(row.comparison_json, null),
  }
}

// 保存进行中状态（题库索引、已答、追问记录等）
function saveSessionState(sid, state) {
  const db = getDb()
  db.prepare('UPDATE interview_sessions SET state_json=? WHERE session_id=?').run(
    JSON.stringify(state || {}),
    sid,
  )
}

// 整场时间到 / 主动结束：标记完成，让报告与历史列表都能正常走完
// 只改完成标记，不动分数；报告生成时仍会重新计算并写 scores_json
function markFinished(sid) {
  const db = getDb()
  db.prepare(
    `UPDATE interview_sessions
       SET finished=1, finished_at = COALESCE(finished_at, datetime('now','localtime'))
     WHERE session_id=?`,
  ).run(sid)
}

// 写入一条问答明细
function addMessage({ sid, userId, role, type, stage, content, isFollowUp }) {
  const db = getDb()
  db.prepare(
    `INSERT INTO interview_messages (session_id, user_id, role, type, stage, content, is_follow_up)
     VALUES (?,?,?,?,?,?,?)`,
  ).run(sid, userId, role, type || '', stage || '', content || '', isFollowUp ? 1 : 0)
}

// 取本场最近 limit 条问答明细（按时间正序），供模型带入多轮上下文
function listRecentMessages(sid, limit = 10) {
  const db = getDb()
  const rows = db
    .prepare(
      'SELECT role, content FROM interview_messages WHERE session_id=? ORDER BY id DESC LIMIT ?',
    )
    .all(sid, limit)
  return rows.reverse().map((m) => ({ role: m.role, content: m.content }))
}

// 保存评估报告
function saveReport(sid, report) {
  const db = getDb()
  db.prepare(
    `UPDATE interview_sessions
       SET scores_json=?, weaknesses_json=?, plan_json=?, summary=?, comparison_json=?, finished=?,
           finished_at = CASE WHEN ? = 1 THEN datetime('now','localtime') ELSE finished_at END
     WHERE session_id=?`,
  ).run(
    JSON.stringify(report.scores || []),
    JSON.stringify(report.weaknesses || []),
    JSON.stringify(report.plan || []),
    report.summary || '',
    JSON.stringify(report.comparison || null),
    report.finished ? 1 : 0,
    report.finished ? 1 : 0,
    sid,
  )
}

// 历史场次列表（当前用户，倒序；支持分页，默认 20 条，上限 50）
function listSessions(userId, { limit = 20, offset = 0 } = {}) {
  const db = getDb()
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 50)
  const safeOffset = Math.max(Number(offset) || 0, 0)
  const total = db.prepare('SELECT COUNT(*) AS n FROM interview_sessions WHERE user_id=?').get(userId).n
  const rows = db
    .prepare(
      `SELECT session_id, position, degraded, finished, summary, scores_json, created_at, finished_at
       FROM interview_sessions WHERE user_id=? ORDER BY id DESC LIMIT ? OFFSET ?`,
    )
    .all(userId, safeLimit, safeOffset)
  return {
    total,
    list: rows.map((r) => ({
      sessionId: r.session_id,
      position: r.position,
      degraded: !!r.degraded,
      finished: !!r.finished,
      summary: r.summary,
      scores: parseJson(r.scores_json, null),
      createdAt: r.created_at,
      finishedAt: r.finished_at,
    })),
  }
}

// 单场明细：场次信息 + 问答记录 + 报告
function getSessionDetail(sid, userId) {
  const session = getSession(sid, userId)
  if (!session) return null
  const db = getDb()
  const messages = db
    .prepare(
      'SELECT role, type, stage, content, is_follow_up, created_at FROM interview_messages WHERE session_id=? ORDER BY id ASC',
    )
    .all(sid)
    .map((m) => ({
      role: m.role,
      type: m.type,
      stage: m.stage,
      content: m.content,
      isFollowUp: !!m.is_follow_up,
      createdAt: m.created_at,
    }))
  return {
    sessionId: session.session_id,
    position: session.position,
    degraded: !!session.degraded,
    finished: !!session.finished,
    retrieved: session.retrieved,
    total: session.bank.length,
    answered: Object.keys((session.state && session.state.answeredSet) || {}).length,
    scores: session.scores,
    // 语音表达指标：与 /api/report 保持一致，历史回看与直接生成报告拿到同一份数据。
    // 旧场次的 scores 里已带 speech 维度明细，这里同样能取到，不需要回填数据。
    speech:
      (session.scores || []).find((s) => s && s.name === '表达流畅度')?.speech || null,
    weaknesses: session.weaknesses,
    plan: session.plan,
    comparison: session.comparison,
    summary: session.summary,
    createdAt: session.created_at,
    // 第四阶段 4.2：逐题复盘结果存在 state_json 里，历史回看与实时报告取同一份
    reviews: (session.state && session.state.reviews) || [],
    // 阶段五：JD 结构化结果与限时配置，历史回看时报告页也要能展示岗位要求与模式
    jd: (session.state && session.state.jd) || null,
    mode: (session.state && session.state.mode) || 'training',
    timing: (session.state && session.state.timing) || null,
    jobMatch: (session.state && session.state.jobMatch) || null,
    messages,
  }
}

module.exports = {
  saveResume,
  getResumeRaw,
  createSession,
  getSession,
  saveSessionState,
  markFinished,
  addMessage,
  listRecentMessages,
  saveReport,
  listSessions,
  getSessionDetail,
}
