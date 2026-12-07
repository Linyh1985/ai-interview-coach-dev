// 把本地测试数据导成 CSV/JSON，方便看每场面试的过程与结果
// 用法：node scripts/export_sessions.js
// 输出：data/export/<时间戳>/sessions.csv、messages.csv、summary.json

const fs = require('fs')
const path = require('path')
const initSqlJs = require(path.join(__dirname, '..', 'shop-server', 'node_modules', 'sql.js'))

const ROOT = path.join(__dirname, '..')
const DB = path.join(ROOT, 'data', 'interview.db')
const OUT_DIR = path.join(ROOT, 'data', 'export', new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19))

function csvCell(v) {
  if (v === null || v === undefined) return ''
  const s = String(v).replace(/\r?\n/g, ' ').replace(/"/g, '""')
  return /[",]/.test(s) ? `"${s}"` : s
}
function toCsv(rows, headers) {
  const head = headers.map((h) => h.key).join(',')
  const body = rows.map((r) => headers.map((h) => csvCell(r[h.key])).join(',')).join('\n')
  return head + '\n' + body + '\n'
}
function parseJson(raw, fallback) {
  try { return JSON.parse(raw) } catch (e) { return fallback }
}

;(async () => {
  if (!fs.existsSync(DB)) {
    console.error('没有找到数据库：' + DB + '（先跑一场本地面试再导出）')
    process.exit(1)
  }
  const SQL = await initSqlJs()
  const db = new SQL.Database(fs.readFileSync(DB))

  const sessions = []
  const st = db.prepare(`
    SELECT s.session_id, s.user_id, u.username, s.position, s.finished, s.scores_json, s.state_json,
           s.summary, s.created_at
    FROM interview_sessions s LEFT JOIN users u ON u.id = s.user_id
    ORDER BY s.id ASC
  `)
  while (st.step()) {
    const r = st.getAsObject()
    const state = parseJson(r.state_json, {})
    const scores = parseJson(r.scores_json, null)
    const jd = state.jd || null
    const jobMatch = state.jobMatch || null
    const answers = Array.isArray(state.answers) ? state.answers : []
    const timing = state.timing || null

    const scoreMap = {}
    if (Array.isArray(scores)) scores.forEach((s) => { scoreMap[s.name || s.dim] = s.score })
    else if (scores && typeof scores === 'object') Object.assign(scoreMap, scores)

    sessions.push({
      session_id: r.session_id,
      username: r.username || r.user_id,
      position: r.position || '',
      mode: state.mode || 'training',
      finished: r.finished ? '是' : '否',
      answered: answers.length,
      jd_role: jd ? jd.role || '' : '',
      jd_must: jd && Array.isArray(jd.must) ? jd.must.length : 0,
      gap_questions: (state.retrieved || []).filter((q) => q && q.gap).length,
      answer_sec: timing ? timing.answerSec : '',
      logic: scoreMap['逻辑表达'] ?? '',
      professional: scoreMap['专业度'] ?? '',
      depth: scoreMap['项目深度'] ?? '',
      stress: scoreMap['抗压能力'] ?? '',
      match_verdict: jobMatch ? jobMatch.verdict || '' : '',
      match_met: jobMatch && jobMatch.summary ? `${jobMatch.summary.met}/${jobMatch.summary.total}` : '',
      summary: r.summary || '',
      created_at: r.created_at,
    })
  }
  st.free()

  const messages = []
  const mt = db.prepare(`
    SELECT m.session_id, m.role, m.type, m.stage, m.is_follow_up, m.content, m.created_at
    FROM interview_messages m ORDER BY m.id ASC
  `)
  while (mt.step()) {
    const r = mt.getAsObject()
    messages.push({
      session_id: r.session_id,
      role: r.role,
      type: r.type || '',
      stage: r.stage || '',
      is_follow_up: r.is_follow_up ? '追问' : '',
      chars: r.content ? String(r.content).length : 0,
      content: r.content,
      created_at: r.created_at,
    })
  }
  mt.free()

  fs.mkdirSync(OUT_DIR, { recursive: true })
  fs.writeFileSync(path.join(OUT_DIR, 'sessions.csv'), toCsv(sessions, [
    { key: 'session_id' }, { key: 'username' }, { key: 'position' }, { key: 'mode' }, { key: 'finished' },
    { key: 'answered' }, { key: 'jd_role' }, { key: 'jd_must' }, { key: 'gap_questions' }, { key: 'answer_sec' },
    { key: 'logic' }, { key: 'professional' }, { key: 'depth' }, { key: 'stress' },
    { key: 'match_verdict' }, { key: 'match_met' }, { key: 'summary' }, { key: 'created_at' },
  ]), 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, 'messages.csv'), toCsv(messages, [
    { key: 'session_id' }, { key: 'role' }, { key: 'type' }, { key: 'stage' }, { key: 'is_follow_up' },
    { key: 'chars' }, { key: 'content' }, { key: 'created_at' },
  ]), 'utf8')

  // 模型调用日志（阶段四 4.5）：没有这张表就跳过，不影响导出
  let calls = []
  try {
    const ct = db.prepare(`
      SELECT scene, model, ms, ok, status, prompt_chars, reply_chars, error, created_at
      FROM llm_calls ORDER BY id ASC
    `)
    while (ct.step()) calls.push(ct.getAsObject())
    ct.free()
  } catch (e) { calls = [] }
  if (calls.length) {
    fs.writeFileSync(path.join(OUT_DIR, 'llm_calls.csv'), toCsv(calls, [
      { key: 'scene' }, { key: 'model' }, { key: 'ms' }, { key: 'ok' }, { key: 'status' },
      { key: 'prompt_chars' }, { key: 'reply_chars' }, { key: 'error' }, { key: 'created_at' },
    ]), 'utf8')
  }
  const sceneStats = {}
  calls.forEach((c) => {
    const s = (sceneStats[c.scene] = sceneStats[c.scene] || { calls: 0, ok: 0, msSum: 0, fail: 0 })
    s.calls++
    if (Number(c.ok)) { s.ok++; s.msSum += Number(c.ms) || 0 } else s.fail++
  })
  Object.keys(sceneStats).forEach((k) => {
    const s = sceneStats[k]
    s.avgMs = s.ok ? Math.round(s.msSum / s.ok) : null
    delete s.msSum
  })

  const done = sessions.filter((s) => s.finished === '是')
  const avg = (k) => {
    const v = done.map((s) => Number(s[k])).filter((n) => !Number.isNaN(n) && n !== 0)
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null
  }
  const summary = {
    exportedAt: new Date().toISOString(),
    sessions: sessions.length,
    finished: done.length,
    withJd: sessions.filter((s) => s.jd_role).length,
    realMode: sessions.filter((s) => s.mode === 'real').length,
    answersTotal: messages.filter((m) => m.role === 'user').length,
    followUpTotal: messages.filter((m) => m.is_follow_up === '追问').length,
    avgAnswered: done.length ? Math.round(done.reduce((a, s) => a + s.answered, 0) / done.length) : null,
    avgScores: { logic: avg('logic'), professional: avg('professional'), depth: avg('depth'), stress: avg('stress') },
    llmCalls: calls.length,
    llmByScene: sceneStats,
  }
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify(summary, null, 2), 'utf8')
  db.close()

  console.log('导出完成：' + OUT_DIR)
  console.log('  场次 ' + summary.sessions + '（完成 ' + summary.finished + '，带 JD ' + summary.withJd + '，真实模式 ' + summary.realMode + '）')
  console.log('  用户作答 ' + summary.answersTotal + ' 条，其中追问 ' + summary.followUpTotal + ' 条')
  console.log('  平均分项 ' + JSON.stringify(summary.avgScores))
  if (calls.length) {
    console.log('  模型调用 ' + calls.length + ' 次：' + Object.keys(sceneStats).map((k) => `${k} ${sceneStats[k].calls}次/均${sceneStats[k].avgMs ?? '-'}ms${sceneStats[k].fail ? '/失败' + sceneStats[k].fail : ''}`).join('，'))
  }
})().catch((e) => { console.error('导出失败：' + e.message); process.exit(1) })
