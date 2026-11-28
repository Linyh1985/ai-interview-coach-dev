// 长期记忆：跨场次沉淀用户薄弱维度、高频缺失关键词、历史岗位与上一场分数
// 纯规则聚合，不调用模型；画像为空时回退到空结构，不影响主流程。
const { getDb } = require('./db')

const parseJson = (text, fallback) => {
  if (!text) return fallback
  try {
    return JSON.parse(text)
  } catch (e) {
    return fallback
  }
}

const EMPTY_PROFILE = () => ({
  weakDimensions: {},
  missingKeywords: {},
  positions: [],
  sessionsCount: 0,
  lastScores: null,
})

// 频次累加并保留 topN，避免关键词/维度无限堆积
const bumpTopN = (map, key, step = 1, topN = 10) => {
  if (!key) return
  map[key] = (map[key] || 0) + step
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]).slice(0, topN)
  Object.keys(map).forEach((k) => delete map[k])
  entries.forEach(([k, v]) => {
    map[k] = v
  })
}

function getProfile(userId) {
  const db = getDb()
  const row = db.prepare('SELECT * FROM user_profiles WHERE user_id=?').get(userId)
  if (!row) return EMPTY_PROFILE()
  return {
    weakDimensions: parseJson(row.weak_dimensions, {}),
    missingKeywords: parseJson(row.missing_keywords, {}),
    positions: parseJson(row.positions, []),
    sessionsCount: row.sessions_count || 0,
    lastScores: parseJson(row.last_scores, null),
  }
}

// 报告生成后，把本场薄弱维度、缺失关键词、岗位与分数合并进长期画像
function upsertAfterReport(userId, report) {
  const db = getDb()
  const prev = getProfile(userId)

  const weak = { ...prev.weakDimensions }
  ;(report.weaknesses || []).forEach((w) => bumpTopN(weak, w.name, 1, 4))

  const missing = { ...prev.missingKeywords }
  ;(report.missingKeywords || []).forEach((k) => bumpTopN(missing, k, 1, 10))

  const positions = [
    ...new Set([...prev.positions, report.position].filter(Boolean)),
  ].slice(-5)

  const scoreMap = {}
  ;(report.scores || []).forEach((s) => {
    scoreMap[s.name] = s.score
  })

  const existing = db.prepare('SELECT id FROM user_profiles WHERE user_id=?').get(userId)
  if (existing) {
    db.prepare(
      `UPDATE user_profiles
         SET weak_dimensions=?, missing_keywords=?, positions=?,
             sessions_count=?, last_scores=?, updated_at=datetime('now','localtime')
       WHERE user_id=?`,
    ).run(
      JSON.stringify(weak),
      JSON.stringify(missing),
      JSON.stringify(positions),
      prev.sessionsCount + 1,
      JSON.stringify(scoreMap),
      userId,
    )
  } else {
    db.prepare(
      `INSERT INTO user_profiles
        (user_id, weak_dimensions, missing_keywords, positions, sessions_count, last_scores)
       VALUES (?,?,?,?,?,?)`,
    ).run(
      userId,
      JSON.stringify(weak),
      JSON.stringify(missing),
      JSON.stringify(positions),
      prev.sessionsCount + 1,
      JSON.stringify(scoreMap),
    )
  }
  return getProfile(userId)
}

module.exports = { getProfile, upsertAfterReport, EMPTY_PROFILE }
