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
// 覆盖各类题目的实质关键词，保证每题都能判定为实质回答并推进到收尾
const UNIVERSAL_ANSWER = '我在课程项目和实践经历里负责前端开发，做过列表组件，运用 Vue、JavaScript 完成功能；这个岗位和我的发展方向匹配，也是我感兴趣的方向，原因是能把所学落地。我的优势是学习能力和执行，能力上还在持续改进。遇到问题我会先排查报错、定位原因，再对比方案尝试解决。入职上手我会按学习计划先看文档、再动手实践，安排好优先级。用 STAR 讲，情境是课程项目，任务是做组件，行动是拆分工序、调用接口，结果是按时上线并有数据支撑。面对压力和被拒绝我能接受并调整心态应对。我的规划是持续成长、达成目标、有所收获。想了解团队节奏和培训晋升方面的问题。'

async function runOne(token) {
  let r = await call('POST', '/interview/start', { token, body: { position: '前端开发实习生', resume: RESUME } })
  const sid = r.data.sessionId
  await call('POST', '/chat', { token, body: { sessionId: sid, message: '开始吧' } })
  let finished = false
  let rounds = 0
  while (!finished && rounds < 12) {
    r = await call('POST', '/chat', { token, body: { sessionId: sid, message: UNIVERSAL_ANSWER } })
    finished = Boolean(r.data.finished)
    rounds++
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
