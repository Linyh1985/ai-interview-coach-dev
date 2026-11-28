// B 档后端工具闭环验证：
// 1) 直接单测 toolRegistry.executeTool 的两个工具；
// 2) 走 HTTP 跑一场面试，观察 chat 返回的 llmTools（模型是否调用工具）。
// 独立验证脚本，不改业务代码；Key 仅由后端 .env 读取，脚本不接触明文。
const path = require('path')
const BASE = 'http://127.0.0.1:3000/api'

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  [PASS] ${name}`) } else { fail++; console.log(`  [FAIL] ${name}`) } }

async function call(method, p, { token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body) }
  const res = await fetch(BASE + p, { method, headers, body: payload })
  const text = await res.text()
  let data = {}; try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
  return { status: res.status, data }
}

async function testTools() {
  console.log('== 1. 工具执行函数单测 ==')
  const registry = require(path.resolve(__dirname, '../shop-server/toolRegistry.js'))

  // retrieve_questions：按题型 + 关键词过滤
  const bank = [
    { id: 1, type: '技术', stage: '技术考察', question: '讲一次接入大模型接口的经历', keywords: ['大模型', '接口'] },
    { id: 2, type: '项目', stage: '项目复盘', question: '项目里你承担了哪些工作', keywords: ['分工', '协作'] },
    { id: 3, type: '技术', stage: '技术考察', question: '接口报错时你怎么兜底', keywords: ['异常', '兜底'] },
  ]
  const r1 = registry.executeTool('retrieve_questions', { type: '技术' }, { session: { bank } })
  ok(r1.ok && r1.result.questions.length === 2, 'retrieve_questions 按题型过滤')
  const r2 = registry.executeTool('retrieve_questions', { keyword: '兜底' }, { session: { bank } })
  ok(r2.ok && r2.result.questions.length === 1 && r2.result.questions[0].id === 3, 'retrieve_questions 按关键词过滤')
  const r3 = registry.executeTool('retrieve_questions', {}, { session: { bank: [] } })
  ok(r3.ok && Array.isArray(r3.result.questions), '空题库返回空数组不报错')

  // get_profile：不存在的用户也应安全返回
  const r4 = registry.executeTool('get_profile', {}, { userId: 'probe_no_such_user' })
  ok(r4.ok && typeof r4.result === 'object', 'get_profile 安全返回（无历史画像可用）')

  // 未知工具不抛异常
  const r5 = registry.executeTool('no_such_tool', {}, {})
  ok(!r5.ok, '未知工具返回 ok=false 且不抛异常')
}

async function testHttpLoop() {
  console.log('\n== 2. 真实会话观察 llmTools ==')
  const stamp = Date.now()
  const r = await call('POST', '/auth/register', { body: { username: `agent_${stamp}`, password: '123456' } })
  const token = r.data.token
  ok(Boolean(token), '注册拿到 token')

  const resume = '应聘前端开发实习生，熟悉 Vue、JavaScript、Axios，做过列表组件和接口联调，注重异常处理。'
  const s = await call('POST', '/interview/start', { token, body: { position: '前端开发实习生', resume } })
  const sid = s.data.sessionId
  ok(Boolean(sid), 'start 拿到 sessionId')

  await call('POST', '/chat', { token, body: { sessionId: sid, message: '请出题' } })

  // 覆盖各类题目的实质关键词，保证每题都能判定为实质回答并推进到收尾
  const universalAnswer = '我在课程项目和实践经历里负责前端开发，做过列表组件，运用 Vue、JavaScript 完成功能；这个岗位和我的发展方向匹配，也是我感兴趣的方向，原因是能把所学落地。我的优势是学习能力和执行，能力上还在持续改进。遇到问题我会先排查报错、定位原因，再对比方案尝试解决。入职上手我会按学习计划先看文档、再动手实践，安排好优先级。用 STAR 讲，情境是课程项目，任务是做组件，行动是拆分工序、调用接口，结果是按时上线并有数据支撑。面对压力和被拒绝我能接受并调整心态应对。我的规划是持续成长、达成目标、有所收获。想了解团队节奏和培训晋升方面的问题。'
  const toolCallsSeen = []
  let finished = false
  let rounds = 0
  while (!finished && rounds < 12) {
    const c = await call('POST', '/chat', { token, body: { sessionId: sid, message: universalAnswer } })
    ok(c.status === 200 && typeof c.data.reply === 'string', '作答返回 200 且 reply 为文本')
    ok(Array.isArray(c.data.llmTools), 'llmTools 字段为数组')
    ;(c.data.llmTools || []).forEach((t) => toolCallsSeen.push(t))
    finished = Boolean(c.data.finished)
    rounds++
  }

  const rep = await call('POST', '/report', { token, body: { sessionId: sid } })
  ok(rep.status === 200 && Array.isArray(rep.data.scores) && rep.data.scores.length === 4, '报告四维得分正常')

  console.log('本次会话观察到的工具调用:', toolCallsSeen.length ? [...new Set(toolCallsSeen)].join(', ') : '（模型本轮未主动调工具，属正常；降级回纯文本）')
}

async function main() {
  await testTools()
  await testHttpLoop()
  console.log(`\n===== 结果: ${pass} 通过 / ${fail} 未通过 =====`)
  process.exit(fail > 0 ? 1 : 0)
}

main().catch((e) => { console.error('验证异常：', e); process.exit(1) })
