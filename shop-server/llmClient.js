// Lv2 大模型调用封装（OpenAI 兼容格式）
// 设计原则：
// 1. 未配置 Key / 调用超时 / 报错时一律降级返回 null，由调用方回退规则引擎模板，主流程不中断。
// 2. 不抛异常到业务层；敏感信息（Key）只从环境变量读取，不在日志里打印。
// 3. 平台可切换：baseUrl / model / provider 走配置，换智谱 / 通义 / 豆包只改环境变量。
// 4. Function Calling：模型可在规则护栏内调用后端工具取接地素材；选题推进与评分仍归规则引擎。

const config = require('./config')
const { buildMessages } = require('./llmPrompts')

const llm = config.llm

// 是否已具备真实调用条件
function isLlmConfigured() {
  return Boolean(llm.enabled && llm.apiKey && llm.baseUrl && llm.model)
}

// 底层请求：返回 { message, finishReason }；任何异常 / 非 200 返回 null
async function chatCompletionRaw(messages, opts = {}) {
  if (!isLlmConfigured()) return null

  const baseUrl = llm.baseUrl.replace(/\/+$/, '')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), llm.timeoutMs)

  try {
    const bodyPayload = {
      model: llm.model,
      messages,
      temperature: opts.temperature ?? llm.temperature,
      max_tokens: opts.maxTokens ?? llm.maxTokens,
    }
    // 思考参数按模型适配：4.7-flash 可关闭思考；5.3 系列强制开启，思考强度走 reasoning_effort
    if (llm.thinking === 'enabled') {
      bodyPayload.thinking = { type: 'enabled' }
      bodyPayload.reasoning_effort = llm.reasoningEffort
    } else {
      bodyPayload.thinking = { type: 'disabled' }
    }
    // 工具定义随请求下发；第二轮回填不再带 tools，强制模型基于素材生成文本
    if (opts.tools && opts.tools.length) {
      bodyPayload.tools = opts.tools
      bodyPayload.tool_choice = 'auto'
    }

    const resp = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llm.apiKey}`,
      },
      body: JSON.stringify(bodyPayload),
      signal: controller.signal,
    })

    if (!resp.ok) {
      console.warn('[LLM] 接口返回非 200：', resp.status)
      return null
    }
    const data = await resp.json()
    const message = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message
      : null
    const finishReason = data && data.choices && data.choices[0] && data.choices[0].finish_reason
    return { message, finishReason: finishReason || '' }
  } catch (err) {
    const reason = err && err.name === 'AbortError' ? '超时' : (err && err.message) || '未知错误'
    console.warn('[LLM] 调用失败，降级规则引擎：', reason)
    return null
  } finally {
    clearTimeout(timer)
  }
}

// 原始对话补全；成功返回文本，任何异常返回 null（兼容旧调用）
async function chatCompletion(messages, opts = {}) {
  const raw = await chatCompletionRaw(messages, opts)
  const content = raw && raw.message && raw.message.content
  return content ? String(content).trim() : null
}

// 从模型文本中剥离 ```json``` 代码块并提取首个 JSON 对象；解析失败返回 null
function parseJsonBlock(text) {
  if (!text) return null
  let t = String(text).trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) return null
  try {
    return JSON.parse(t.slice(start, end + 1))
  } catch (e) {
    return null
  }
}

// 高层纯文本生成入口：按场景生成追问 / 点评 / 建议；不可用返回 null
async function generateReply({ profile, scene, question, userAnswer, history }) {
  if (!isLlmConfigured()) return null
  const messages = buildMessages({ profile, scene, question, userAnswer, history })
  return chatCompletion(messages)
}

// 结构化生成入口：要求模型输出 JSON，解析为对象；不可用 / 解析失败返回 null，由调用方回退规则模板
async function generateStructuredReply(input) {
  if (!isLlmConfigured()) return null
  const messages = buildMessages(input)
  const content = await chatCompletion(messages)
  return parseJsonBlock(content)
}

// 工具调用闭环：模型先决定是否调用工具 → 后端执行 → 结果回填 → 模型基于素材生成文案。
// 仅做一轮工具往返，防止死循环；任一环节失败回退纯文本或 null，主流程不中断。
// 返回 { content, usedTools: [{ name, args }] }；不可用返回 null。
async function generateReplyWithTools(input) {
  if (!isLlmConfigured()) return null
  const messages = buildMessages(input)

  const first = await chatCompletionRaw(messages, { tools: input.tools })
  if (!first) return null

  const assistantMsg = first.message || {}
  const toolCalls = Array.isArray(assistantMsg.tool_calls) ? assistantMsg.tool_calls : []
  const usedTools = []

  if (!toolCalls.length) {
    return assistantMsg.content
      ? { content: String(assistantMsg.content).trim(), usedTools: [] }
      : null
  }

  const followMsgs = []
  for (const tc of toolCalls) {
    const fn = (tc && tc.function) || {}
    let parsed = {}
    try { parsed = fn.arguments ? JSON.parse(fn.arguments) : {} } catch { parsed = null }

    let toolResult = { ok: false, reason: '参数非法，未执行' }
    if (parsed && typeof input.executeTool === 'function') {
      try { toolResult = input.executeTool(fn.name, parsed, input.ctx) || toolResult } catch (e) {
        toolResult = { ok: false, reason: (e && e.message) || '工具执行失败' }
      }
    }
    usedTools.push({ name: fn.name, args: parsed })

    followMsgs.push({
      role: 'assistant',
      content: null,
      tool_calls: [{
        id: tc.id,
        type: 'function',
        function: { name: fn.name, arguments: JSON.stringify(parsed || {}) },
      }],
    })
    followMsgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(toolResult) })
  }

  // 第二轮：回填工具结果，不再带 tools，让模型基于真实素材组织文案
  const round2 = await chatCompletionRaw([...messages, ...followMsgs], {})
  if (round2 && round2.message && round2.message.content && round2.message.content.trim()) {
    return { content: String(round2.message.content).trim(), usedTools }
  }
  // 第二轮失败：回退第一轮已有文本
  return assistantMsg.content
    ? { content: String(assistantMsg.content).trim(), usedTools }
    : null
}

// 状态自检（不返回 Key 明文），供联调核对配置是否就位
function status() {
  return {
    enabled: llm.enabled,
    configured: isLlmConfigured(),
    provider: llm.provider,
    model: llm.model || '',
    baseUrl: llm.baseUrl || '',
    toolsEnabled: Boolean(llm.toolsEnabled),
  }
}

module.exports = {
  isLlmConfigured,
  chatCompletion,
  chatCompletionRaw,
  generateReply,
  generateStructuredReply,
  generateReplyWithTools,
  status,
}
