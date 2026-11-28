// 降级路径格式复验：LLM/Embedding 关闭时，报告弱点文案仍应保持
// 「可取：…；不足：…」结构化口径，且无裸 JSON。
// 用法：先以临时端口 + 临时库 + LLM_ENABLED=false 起后端，再跑本脚本。
const BASE = process.env.DEG_BASE || 'http://127.0.0.1:3011/api'
const stamp = Date.now()
const u = `deg_fmt_${stamp}`
const PASS = '123456'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  [PASS] ${name}`) }
  else { fail++; console.log(`  [FAIL] ${name}`) }
}

async function call(method, path, { token, body } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/json'
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let data = {}
  try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
  return { status: res.status, data }
}

async function main() {
  let r = await call('POST', '/auth/register', { body: { username: u, password: PASS, nickname: '降级复验' } })
  ok(r.status === 200 && r.data.token, '注册拿到 token')
  const token = r.data.token

  const resume = '张三，应聘前端开发实习生。熟悉 Vue、JavaScript、HTML、CSS，做过课程项目组件开发，用过 Axios 调用接口，沟通能力良好。'
  r = await call('POST', '/interview/start', { token, body: { position: '前端开发实习生', resume } })
  ok(r.status === 200 && r.data.sessionId, 'start 选题正常')
  const sid = r.data.sessionId

  const answer = '我在课程项目和实践经历里负责前端开发，做过列表组件，运用 Vue、JavaScript 完成功能；这个岗位和我的发展方向匹配。我的优势是学习能力和执行，遇到问题先排查报错、定位原因，再对比方案尝试解决。用 STAR 讲，情境是课程项目，任务是做组件，行动是拆分工序、调用接口，结果是按时上线并有数据支撑。面对压力我能接受并调整心态应对。'
  let finished = false
  let rounds = 0
  while (!finished && rounds < 12) {
    r = await call('POST', '/chat', { token, body: { sessionId: sid, message: answer } })
    finished = Boolean(r.data.finished)
    rounds++
  }
  ok(finished, '面试答完进入收尾')

  r = await call('POST', '/report', { token, body: { sessionId: sid } })
  ok(r.status === 200 && Array.isArray(r.data.weaknesses), '报告返回弱点列表')

  const weaknesses = r.data.weaknesses || []
  weaknesses.forEach((w, i) => {
    const d = String(w.detail || '')
    ok(d.startsWith('可取：'), `弱点 ${i + 1} 以「可取：」开头`)
    ok(d.includes('不足：'), `弱点 ${i + 1} 含「不足：」`)
    ok(!/[{}]/.test(d), `弱点 ${i + 1} 无裸 JSON`)
    console.log(`      示例：${d}`)
  })

  const plan = r.data.plan || []
  plan.forEach((p, i) => {
    ok(String(p.detail || '').trim().length > 0, `提升计划 ${i + 1} 有可落地建议`)
  })

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`)
  process.exit(fail ? 1 : 0)
}

main().catch((e) => { console.error('复验异常：', e.message); process.exit(1) })
