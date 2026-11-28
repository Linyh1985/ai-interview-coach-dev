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

  const answers = [
    '我用 Vue 开发过列表组件，调用后端接口拿到数据，用 v-for 渲染，加了 loading 状态。',
    '项目里我负责组件拆分和接口对接，和队友配合完成交付，遇到问题先查文档再讨论。',
    '我会用 JavaScript 处理数据，注意了异常处理和边界情况，结果按时上线。',
  ]
  let finished = false
  for (let i = 0; i < answers.length && !finished; i++) {
    r = await call('POST', '/chat', { token, body: { sessionId: sid, message: answers[i] } })
    finished = Boolean(r.data.finished)
    ok(r.status === 200 && typeof r.data.reply === 'string', `第 ${i + 1} 轮作答返回正常`)
    console.log(`  轮次${i + 1} [type=${r.data.type} stage=${r.data.stage} llmUsed=${r.data.llmUsed}] ${r.data.reply}`)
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
