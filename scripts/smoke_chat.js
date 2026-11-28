// 接入 Lv2 后的 HTTP 链路冒烟：注册→选题→开场→多轮作答→报告→跨用户 404
// llmUsed=true 表示本轮追问由模型生成；false 表示模型不可用已回退规则话术（均属预期）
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

async function main() {
  const stamp = Date.now()
  const username = `smoke_${stamp}`
  const other = `smoke_other_${stamp}`

  let r = await call('POST', '/auth/register', { body: { username, password: '123456' } })
  const token = r.data.token
  ok(!!token, '注册拿到 token')

  r = await call('POST', '/interview/start', {
    token,
    body: { position: '前端开发实习生', resume: '熟悉 Vue、JavaScript、HTML、CSS，做过列表组件开发，调用接口渲染数据，注重沟通配合。' },
  })
  const sid = r.data.sessionId
  ok(r.status === 200 && sid, 'start 选题正常')

  r = await call('POST', '/chat', { token, body: { sessionId: sid, message: '开始吧' } })
  ok(r.status === 200 && r.data.reply, '开场抛题正常')
  console.log('  首题：', r.data.reply)

  // 覆盖各类题目的实质关键词，保证每题都能判定为实质回答并推进到收尾
  const universalAnswer = '我在课程项目和实践经历里负责前端开发，做过列表组件，运用 Vue、JavaScript 完成功能；这个岗位和我的发展方向匹配，也是我感兴趣的方向，原因是能把所学落地。我的优势是学习能力和执行，能力上还在持续改进。遇到问题我会先排查报错、定位原因，再对比方案尝试解决。入职上手我会按学习计划先看文档、再动手实践，安排好优先级。用 STAR 讲，情境是课程项目，任务是做组件，行动是拆分工序、调用接口，结果是按时上线并有数据支撑。面对压力和被拒绝我能接受并调整心态应对。我的规划是持续成长、达成目标、有所收获。想了解团队节奏和培训晋升方面的问题。'
  let finished = false
  let rounds = 0
  while (!finished && rounds < 12) {
    r = await call('POST', '/chat', { token, body: { sessionId: sid, message: universalAnswer } })
    finished = Boolean(r.data.finished)
    ok(r.status === 200 && typeof r.data.reply === 'string', `第 ${rounds + 1} 轮作答返回正常`)
    console.log(`  轮次${rounds + 1} [type=${r.data.type} stage=${r.data.stage} llmUsed=${r.data.llmUsed}] ${r.data.reply}`)
    rounds++
  }

  r = await call('POST', '/report', { token, body: { sessionId: sid } })
  ok(r.status === 200 && Array.isArray(r.data.scores) && r.data.scores.length === 4, '报告四维得分正常')
  console.log('  得分：', r.data.scores.map((s) => `${s.name}=${s.score}`).join(' '))

  // 跨用户 404
  const ro = await call('POST', '/auth/register', { body: { username: other, password: '123456' } })
  const otherToken = ro.data.token
  const r3 = await call('GET', `/sessions/${sid}`, { token: otherToken })
  ok(r3.status === 404, '跨用户访问他场记录返回 404')

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('异常：', e); process.exit(1) })
