// 真实大模型调用实测：核对配置状态 + 直连一次 chat/completions，打印状态与返回
require('./_env')
const config = require('../shop-server/config')
const BASE = 'http://127.0.0.1:3000/api'
const llm = config.llm

async function main() {
  console.log('== 本地配置（Key 不打印明文）==')
  console.log('provider:', llm.provider, '| model:', llm.model, '| baseUrl:', llm.baseUrl)
  console.log('apiKey 长度:', llm.apiKey.length, '| 配置完整:', Boolean(llm.enabled && llm.apiKey && llm.baseUrl && llm.model))

  // 注册拿 token 调自检接口
  const stamp = Date.now()
  const username = `lm_live_${stamp}`
  let res = await fetch(BASE + '/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: '123456' }),
  })
  const reg = await res.json()
  const token = reg.token
  res = await fetch(BASE + '/llm/status', { headers: { Authorization: `Bearer ${token}` } })
  const status = await res.json()
  console.log('\n== /api/llm/status ==')
  console.log(JSON.stringify(status))

  // 直连大模型接口实测
  const url = llm.baseUrl.replace(/\/+$/, '') + '/chat/completions'
  console.log('\n== 直连实测 ==', url)
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llm.apiKey}`,
      },
      body: JSON.stringify({
        model: llm.model,
        messages: [
          { role: 'system', content: '你是一名模拟面试教练，用中文简洁回答。' },
          { role: 'user', content: '用一句话点评：候选人回答"我用 Vue 开发过列表组件，调用接口渲染数据"。' },
        ],
        temperature: llm.temperature,
        max_tokens: llm.maxTokens,
        thinking: { type: 'disabled' },
      }),
    })
    const text = await resp.text()
    console.log('HTTP', resp.status)
    let data = {}
    try { data = JSON.parse(text) } catch { data = { raw: text } }
    if (resp.ok) {
      console.log('完整返回体：', JSON.stringify(data, null, 2).slice(0, 1200))
      const msg = data.choices && data.choices[0] && data.choices[0].message
      console.log('message 字段：', msg ? JSON.stringify(msg) : '无')
    } else {
      console.log('返回体：', JSON.stringify(data).slice(0, 500))
      console.log('\n结果：调用失败，按上面状态码/报错排查')
    }
  } catch (e) {
    console.log('请求异常：', e.message)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
