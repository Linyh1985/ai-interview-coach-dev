// 后端全链路命令行回归（Node 内置 fetch）。跑完即退出。
const BASE = 'http://127.0.0.1:3000/api'
const stamp = Date.now()
const u1 = `reg_u1_${stamp}`
const u2 = `reg_u2_${stamp}`
const PASS = '123456'

let pass = 0
let fail = 0
const ok = (cond, name) => {
  if (cond) { pass++; console.log(`  [PASS] ${name}`) }
  else { fail++; console.log(`  [FAIL] ${name}`) }
}

async function call(method, path, { token, body, form } = {}) {
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  let payload
  if (form) {
    payload = form
  } else if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const res = await fetch(BASE + path, { method, headers, body: payload })
  let data = {}
  const text = await res.text()
  try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
  return { status: res.status, data }
}

async function main() {
  console.log('== 1. 未登录拦截 ==')
  let r = await call('GET', '/sessions')
  ok(r.status === 401, '未登录访问历史返回 401')

  console.log('== 2. 注册与错误分支 ==')
  r = await call('POST', '/auth/register', { body: { username: u1, password: PASS, nickname: '回归一号' } })
  ok(r.status === 200 && r.data.token && r.data.user, '新账号注册返回 token/user')
  const t1 = r.data.token

  r = await call('POST', '/auth/register', { body: { username: u1, password: PASS } })
  ok(r.status === 400, '重名注册返回 400')

  r = await call('POST', '/auth/register', { body: { username: 'ab', password: PASS } })
  ok(r.status === 400, '用户名过短返回 400')

  r = await call('POST', '/auth/register', { body: { username: `reg_short_${stamp}`, password: '123' } })
  ok(r.status === 400, '密码过短返回 400')

  r = await call('POST', '/auth/login', { body: { username: u1, password: 'wrong-pass' } })
  ok(r.status === 400, '错误密码登录返回 400')

  r = await call('POST', '/auth/login', { body: { username: u1, password: PASS } })
  ok(r.status === 200 && r.data.token, '正确登录返回 token')

  console.log('== 3. 坏 token ==')
  r = await call('GET', '/sessions', { token: 'invalid.token.here' })
  ok(r.status === 401, '坏 token 返回 401')

  console.log('== 4. 主流程：开始面试 ==')
  const resume = '张三，应聘前端开发实习生。熟悉 Vue、JavaScript、HTML、CSS，做过课程项目组件开发，用过 Axios 调用接口，沟通能力良好。'
  r = await call('POST', '/interview/start', { token: t1, body: { position: '前端开发实习生', resume } })
  ok(r.status === 200 && r.data.sessionId && Array.isArray(r.data.preview), 'start 返回 sessionId 与题目预览')
  const sid = r.data.sessionId
  ok(r.data.profile && r.data.profile.position, '返回简历画像')

  console.log('== 5. 多轮对话 ==')
  r = await call('POST', '/chat', { token: t1, body: { sessionId: sid, message: '请出题' } })
  ok(r.status === 200 && r.data.reply && r.data.finished === false, '开场抛出第一题')

  // 覆盖各类题目的实质关键词，保证每题都能判定为实质回答并推进到收尾
  const universalAnswer = '我在课程项目和实践经历里负责前端开发，做过列表组件，运用 Vue、JavaScript 完成功能；这个岗位和我的发展方向匹配，也是我感兴趣的方向，原因是能把所学落地。我的优势是学习能力和执行，能力上还在持续改进。遇到问题我会先排查报错、定位原因，再对比方案尝试解决。入职上手我会按学习计划先看文档、再动手实践，安排好优先级。用 STAR 讲，情境是课程项目，任务是做组件，行动是拆分工序、调用接口，结果是按时上线并有数据支撑。面对压力和被拒绝我能接受并调整心态应对。我的规划是持续成长、达成目标、有所收获。想了解团队节奏和培训晋升方面的问题。'
  let finished = false
  let rounds = 0
  while (!finished && rounds < 12) {
    r = await call('POST', '/chat', { token: t1, body: { sessionId: sid, message: universalAnswer } })
    ok(r.status === 200 && typeof r.data.reply === 'string', `第 ${rounds + 1} 轮回答返回结果`)
    finished = Boolean(r.data.finished)
    rounds++
  }
  ok(finished, '面试答完进入收尾')

  console.log('== 6. 报告 ==')
  r = await call('POST', '/report', { token: t1, body: { sessionId: sid } })
  ok(r.status === 200 && Array.isArray(r.data.scores) && r.data.scores.length === 4, '报告含四维得分')
  ok(Array.isArray(r.data.weaknesses) && Array.isArray(r.data.plan), '报告含弱点与提升计划')

  console.log('== 7. 历史列表与明细 ==')
  r = await call('GET', '/sessions', { token: t1 })
  ok(r.status === 200 && Array.isArray(r.data.sessions) && r.data.sessions.some(s => s.sessionId === sid), '历史列表含本场')
  r = await call('GET', `/sessions/${sid}`, { token: t1 })
  ok(r.status === 200 && Array.isArray(r.data.messages), '单场明细含问答记录')

  console.log('== 8. 跨用户越权 ==')
  r = await call('POST', '/auth/register', { body: { username: u2, password: PASS } })
  const t2 = r.data.token
  r = await call('POST', '/report', { token: t2, body: { sessionId: sid } })
  ok(r.status === 404, '跨用户取对方报告返回 404')
  r = await call('POST', '/chat', { token: t2, body: { sessionId: sid, message: '越权试探' } })
  ok(r.status === 404, '跨用户进对方会话返回 404')

  console.log('== 9. 岗位推荐 ==')
  r = await call('POST', '/match-jobs', { token: t1, body: { resumeText: resume } })
  ok(r.status === 200 && Array.isArray(r.data.jobs) && r.data.jobs.length > 0, '岗位推荐返回岗位列表')

  console.log('== 10. PDF 错误分支 ==')
  r = await call('POST', '/resume/parse-pdf', { body: {} })
  ok(r.status === 401, '未登录上传 PDF 返回 401')
  r = await call('POST', '/resume/parse-pdf', { token: t1 })
  ok(r.status === 400, '无文件上传返回 400')

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('回归异常：', e); process.exit(1) })
