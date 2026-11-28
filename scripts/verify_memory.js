// 跨场次长期记忆验证：同账号连跑两场，核对第二场报告带出与第一场的分数对比
const BASE = 'http://127.0.0.1:3000/api'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  [PASS] ${name}`) } else { fail++; console.log(`  [FAIL] ${name}`) } }

async function call(method, path, { token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await fetch(BASE + path, { method, headers, body: payload })
  const text = await res.text()
  let data = {}; try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
  return { status: res.status, data }
}

const RESUME = '熟悉 Vue、JavaScript、HTML、CSS，做过列表组件开发，调用接口渲染数据，注重沟通配合。'
const ANSWERS = [
  '我用 Vue 开发过列表组件，调用后端接口拿到数据，用 v-for 渲染，加了 loading 状态。',
  '项目里我负责组件拆分和接口对接，和队友配合完成交付，遇到问题先查文档再讨论。',
  '我会用 JavaScript 处理数据，注意了异常处理和边界情况，结果按时上线。',
]

async function runOne(token) {
  let r = await call('POST', '/interview/start', { token, body: { position: '前端开发实习生', resume: RESUME } })
  const sid = r.data.sessionId
  await call('POST', '/chat', { token, body: { sessionId: sid, message: '开始吧' } })
  let finished = false
  for (const a of ANSWERS) {
    if (finished) break
    r = await call('POST', '/chat', { token, body: { sessionId: sid, message: a } })
    finished = Boolean(r.data.finished)
  }
  r = await call('POST', '/report', { token, body: { sessionId: sid } })
  return r.data
}

const scoreMap = (scores) => Object.fromEntries(scores.map((s) => [s.name, s.score]))

async function main() {
  const stamp = Date.now()
  const r = await call('POST', '/auth/register', { body: { username: `mem_${stamp}`, password: '123456' } })
  const token = r.data.token
  ok(!!token, '注册拿到 token')

  const rep1 = await runOne(token)
  ok(rep1.scores && rep1.scores.length === 4, '第一场四维得分正常')
  ok(rep1.comparison === null, '首场无历史，comparison 为 null')
  ok(Array.isArray(rep1.missingKeywords), '第一场返回缺失关键词数组')
  const s1 = scoreMap(rep1.scores)
  console.log('  第一场得分：', rep1.scores.map((s) => `${s.name}=${s.score}`).join(' '))

  const rep2 = await runOne(token)
  ok(rep2.scores && rep2.scores.length === 4, '第二场四维得分正常')
  ok(rep2.comparison != null, '第二场带出跨场次对比')
  if (rep2.comparison) {
    const prev = rep2.comparison.previous
    const matchPrev = rep2.scores.every((s) => prev[s.name] === s1[s.name])
    ok(matchPrev, '对比基线等于第一场分数')
    const deltasOk = rep2.scores.every((s) => rep2.comparison.deltas[s.name] === s.score - s1[s.name])
    ok(deltasOk, '各维度差值 = 本场 - 上场')
    console.log('  第二场得分：', rep2.scores.map((s) => `${s.name}=${s.score}`).join(' '))
    console.log('  维度差值：', JSON.stringify(rep2.comparison.deltas))
  }

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('异常：', e); process.exit(1) })
