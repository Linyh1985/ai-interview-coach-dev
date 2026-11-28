// Lv2 骨架验证：自检接口、未配置降级、规则主流程不破坏
const BASE = 'http://127.0.0.1:3000/api'
const llmClient = require('../shop-server/llmClient')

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
  const username = `lm_skel_${stamp}`

  console.log('== 自检接口鉴权 ==')
  let r = await call('GET', '/llm/status')
  ok(r.status === 401, '未登录访问 llm/status 返回 401')

  r = await call('POST', '/auth/register', { body: { username, password: '123456' } })
  const token = r.data.token
  ok(!!token, '注册拿到 token')

  console.log('== 未配置 Key 状态 ==')
  r = await call('GET', '/llm/status', { token })
  ok(r.status === 200, '登录后 llm/status 返回 200')
  ok(r.data.configured === false, '未配置 Key 时 configured=false')
  ok(r.data.enabled === true, 'enabled 开关为 true')
  ok(!('apiKey' in r.data) && !('secret' in r.data), '状态响应不含 Key 明文')
  console.log('  状态：', JSON.stringify(r.data))

  console.log('== 封装层降级 ==')
  ok(llmClient.isLlmConfigured() === false, 'isLlmConfigured() 为 false')
  const reply = await llmClient.generateReply({
    profile: { position: '前端开发', keywords: ['Vue'], highlights: [] },
    scene: 'comment', question: '介绍一个项目', userAnswer: '用 Vue 写了列表组件', history: [],
  })
  ok(reply === null, '未配置 Key 时 generateReply 返回 null（降级）')

  console.log('== 规则主流程回归 ==')
  r = await call('POST', '/interview/start', { token, body: { position: '前端开发实习生', resume: '熟悉 Vue、JavaScript、HTML、CSS，做过组件开发，沟通良好。' } })
  const sid = r.data.sessionId
  ok(r.status === 200 && sid, 'start 选题正常')
  r = await call('POST', '/chat', { token, body: { sessionId: sid, message: '请出题' } })
  ok(r.status === 200 && r.data.reply, '开场抛题正常')
  r = await call('POST', '/chat', { token, body: { sessionId: sid, message: '我用 Vue 开发过列表组件，调用接口渲染数据，和队友配合交付。' } })
  ok(r.status === 200 && typeof r.data.reply === 'string', '回答后推进正常')
  r = await call('POST', '/report', { token, body: { sessionId: sid } })
  ok(r.status === 200 && Array.isArray(r.data.scores) && r.data.scores.length === 4, '报告四维得分正常')

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('异常：', e); process.exit(1) })
