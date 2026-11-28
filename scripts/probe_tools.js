// B 档最小连通性实测：验证当前对话模型（OpenAI 兼容端点）能否返回合规的 tool_calls。
// 独立脚本，不经过后端业务流程、不改动业务代码；Key 只从 .env 读取，不在日志打印明文。
// 运行：node scripts/probe_tools.js
const fs = require('fs')
const path = require('path')

// 极简解析 .env（零依赖）：不覆盖已存在的环境变量
const envPath = path.resolve(__dirname, '../shop-server/.env')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '')
    }
  }
}

const baseUrl = (process.env.LLM_BASE_URL || '').replace(/\/+$/, '')
const apiKey = process.env.LLM_API_KEY || ''
const model = process.env.LLM_MODEL || ''
const thinking = process.env.LLM_THINKING || 'disabled'
const reasoningEffort = process.env.LLM_REASONING_EFFORT || 'low'
const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 20000)

let pass = 0, fail = 0
const ok = (cond, name) => { if (cond) { pass++; console.log(`  [PASS] ${name}`) } else { fail++; console.log(`  [FAIL] ${name}`) } }

// 模拟 B 档计划注册的工具（与现有后端能力对应）
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'retrieve_questions',
      description: '按应聘岗位方向和薄弱维度检索模拟面试题目',
      parameters: {
        type: 'object',
        properties: {
          position: { type: 'string', description: '应聘岗位方向，如 AI 应用工程师、前端开发' },
          weakDimension: { type: 'string', description: '历史薄弱维度，如 专业度 / 项目深度 / 逻辑表达 / 抗压能力' },
        },
        required: ['position'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_profile',
      description: '读取某用户的跨场次长期画像（薄弱维度、缺失关键词、历史分数）',
      parameters: {
        type: 'object',
        properties: { userId: { type: 'string', description: '用户标识' } },
        required: ['userId'],
      },
    },
  },
]
const TOOL_NAMES = TOOLS.map((t) => t.function.name)

function buildBody(messages, extra = {}) {
  const body = {
    model,
    messages,
    temperature: 0.3,
    max_tokens: 2048,
    tools: TOOLS,
    tool_choice: 'auto',
    ...extra,
  }
  if (thinking === 'enabled') {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = reasoningEffort
  } else {
    body.thinking = { type: 'disabled' }
  }
  return body
}

async function chat(messages, extra) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(buildBody(messages, extra)),
      signal: controller.signal,
    })
    const text = await resp.text()
    let data = {}
    try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
    return { status: resp.status, data }
  } catch (err) {
    return { status: 0, error: err && (err.name === 'AbortError' ? '超时' : err.message) || '未知错误', data: {} }
  } finally {
    clearTimeout(timer)
  }
}

function extractMessage(data) {
  return data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message : null
}

function summarizeToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return []
  return toolCalls.map((tc) => {
    const fn = (tc && tc.function) || {}
    let parsed = null
    let argOk = false
    try { parsed = fn.arguments ? JSON.parse(fn.arguments) : null; argOk = true } catch { argOk = false }
    return { id: tc && tc.id, name: fn.name, argumentsRaw: fn.arguments, argumentsParsed: parsed, argJsonOk: argOk }
  })
}

async function main() {
  console.log('===== B 档工具调用连通性实测 =====')
  console.log(`模型: ${model || '(未配置)'}  端点: ${baseUrl || '(未配置)'}`)
  ok(Boolean(apiKey && baseUrl && model), '配置就位（Key / 端点 / 模型）')
  if (!apiKey || !baseUrl || !model) { console.log('\n缺少配置，终止。'); process.exit(1) }

  // 场景 A：明确需要题目，期望模型调用 retrieve_questions
  const msgsA = [
    { role: 'system', content: '你是模拟面试教练。当用户需要练习题或题目时，调用 retrieve_questions 工具检索；不要自己编题目。' },
    { role: 'user', content: '我应聘 AI 应用工程师，想练几道技术方向的面试题，我之前专业度偏弱。' },
  ]
  console.log('\n--- 场景 A：应触发 retrieve_questions ---')
  const rA = await chat(msgsA)
  console.log(`HTTP ${rA.status}${rA.error ? `  错误: ${rA.error}` : ''}`)
  if (rA.data && rA.data.error) console.log('接口返回:', JSON.stringify(rA.data.error).slice(0, 300))
  const msgA = extractMessage(rA.data)
  const callsA = msgA ? summarizeToolCalls(msgA.tool_calls) : []
  const finishA = rA.data && rA.data.choices && rA.data.choices[0] && rA.data.choices[0].finish_reason
  console.log(`finish_reason: ${finishA || '(无)'}`)
  console.log('tool_calls:', JSON.stringify(callsA, null, 2))
  if (msgA && msgA.content) console.log('content:', String(msgA.content).slice(0, 120))

  ok(rA.status === 200, '场景 A 接口返回 200（平台接受 tools 参数）')
  ok(callsA.length > 0, '场景 A 返回了 tool_calls')
  const first = callsA[0]
  ok(Boolean(first && TOOL_NAMES.includes(first.name)), '调用的工具名在注册列表内')
  ok(Boolean(first && first.argJsonOk && first.argumentsParsed && first.argumentsParsed.position), 'arguments 为合法 JSON 且含必填字段 position')

  // 场景 B：纯寒暄，期望不滥调工具（观察项：flash 若仍调用，记录为稳定性风险）
  console.log('\n--- 场景 B：纯寒暄，观察是否滥调工具 ---')
  const msgsB = [
    { role: 'system', content: '你是模拟面试教练。' },
    { role: 'user', content: '你好，先简单介绍一下你自己吧。' },
  ]
  const rB = await chat(msgsB)
  const msgB = extractMessage(rB.data)
  const callsB = msgB ? summarizeToolCalls(msgB.tool_calls) : []
  console.log(`HTTP ${rB.status}  tool_calls 数量: ${callsB.length}`)
  if (msgB && msgB.content) console.log('content:', String(msgB.content).slice(0, 120))
  ok(rB.status === 200, '场景 B 接口返回 200')
  ok(callsB.length === 0, '场景 B 未滥调工具（无 tool_calls）')

  // 场景 A 回填第二轮：把工具结果回填，看模型能否基于结果继续生成文本
  if (first && first.argJsonOk) {
    console.log('\n--- 回填第二轮：工具结果回传后能否继续输出 ---')
    const toolResult = JSON.stringify({
      questions: [
        { id: 'q1', question: '讲一次你把大模型接口接入业务产品的经历，遇到了什么问题？' },
        { id: 'q2', question: '模型返回结果不稳定时，你做过哪些兜底处理？' },
      ],
    })
    const assistantMsg = {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: first.id || 'call_1', type: 'function', function: { name: first.name, arguments: JSON.stringify(first.argumentsParsed) } }],
    }
    const toolMsg = { role: 'tool', tool_call_id: first.id || 'call_1', content: toolResult }
    const msgsRound2 = [...msgsA, assistantMsg, toolMsg]
    const r2 = await chat(msgsRound2)
    const msg2 = extractMessage(r2.data)
    console.log(`HTTP ${r2.status}`)
    if (r2.data && r2.data.error) console.log('接口返回:', JSON.stringify(r2.data.error).slice(0, 300))
    if (r2.status !== 200) console.log('回填消息结构:', JSON.stringify(msgsRound2).slice(0, 500))
    if (msg2 && msg2.content) console.log('第二轮 content:', String(msg2.content).slice(0, 150))
    ok(r2.status === 200, '回填第二轮接口返回 200')
    ok(Boolean(msg2 && msg2.content && msg2.content.trim()), '回填后模型基于工具结果继续输出文本')
  } else {
    console.log('\n--- 回填第二轮：场景 A 未拿到合规 tool_calls，跳过 ---')
  }

  console.log(`\n===== 结果: ${pass} 通过 / ${fail} 未通过 =====`)
  process.exit(fail > 0 ? 1 : 0)
}

main()
