// Lv2 大模型调用封装（OpenAI 兼容格式）
// 设计原则：
// 1. 未配置 Key / 调用超时 / 报错时一律降级返回 null，由调用方回退规则引擎模板，主流程不中断。
// 2. 不抛异常到业务层；敏感信息（Key）只从环境变量读取，不在日志里打印。
// 3. 平台可切换：baseUrl / model / provider 走配置，换智谱 / 通义 / 豆包只改环境变量。

const config = require('./config')
const { buildMessages } = require('./llmPrompts')

const llm = config.llm

// 是否已具备真实调用条件
function isLlmConfigured() {
  return Boolean(
    llm.enabled && llm.apiKey && llm.baseUrl && llm.model,
  )
}

// 原始对话补全；成功返回文本，任何异常返回 null
async function chatCompletion(messages, opts = {}) {
  if (!isLlmConfigured()) return null

  const baseUrl = llm.baseUrl.replace(/\/+$/, '')
  const url = `${baseUrl}/chat/completions`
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

    const resp = await fetch(url, {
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
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : ''
    return content ? String(content).trim() : null
  } catch (err) {
    const reason = err && err.name === 'AbortError' ? '超时' : (err && err.message) || '未知错误'
    console.warn('[LLM] 调用失败，降级规则引擎：', reason)
    return null
  } finally {
    clearTimeout(timer)
  }
}

// 高层生成入口：按场景生成追问 / 点评 / 建议；不可用返回 null
async function generateReply({ profile, scene, question, userAnswer, history }) {
  if (!isLlmConfigured()) return null
  const messages = buildMessages({ profile, scene, question, userAnswer, history })
  return chatCompletion(messages)
}

// 状态自检（不返回 Key 明文），供联调核对配置是否就位
function status() {
  return {
    enabled: llm.enabled,
    configured: isLlmConfigured(),
    provider: llm.provider,
    model: llm.model || '',
    baseUrl: llm.baseUrl || '',
  }
}

module.exports = {
  isLlmConfigured,
  chatCompletion,
  generateReply,
  status,
}
