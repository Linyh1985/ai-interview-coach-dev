// 直连探测：embedding 平台（OpenAI 兼容 /embeddings），核对响应结构、维度与同类/异类余弦
require('./_env')
const config = require('../shop-server/config')

async function main() {
  const emb = config.embedding
  const baseUrl = emb.baseUrl.replace(/\/+$/, '')
  const url = `${baseUrl}/embeddings`

  const input = [
    '前端开发实习生，熟悉 Vue JavaScript 组件开发与接口联调',
    '销售实习生，负责门店客户接待、产品讲解与成交转化',
    '前端开发实习生，参与 Web 页面与组件维护，熟悉 Vue 生态',
  ]

  const payload = { model: emb.model, input }
  if (emb.dimensions > 0) payload.dimensions = emb.dimensions

  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${emb.apiKey}`,
    },
    body: JSON.stringify(payload),
  })

  console.log('endpoint:', url)
  console.log('model:', emb.model)
  console.log('status:', resp.status)
  const data = await resp.json()
  if (!resp.ok) {
    console.log('错误响应：', JSON.stringify(data).slice(0, 600))
    return
  }

  console.log('model returned:', data.model)
  console.log('count:', data.data.length)
  console.log('dim:', data.data[0].embedding.length)
  console.log('usage:', JSON.stringify(data.usage))

  const cosine = (a, b) => {
    let dot = 0
    let na = 0
    let nb = 0
    for (let i = 0; i < a.length; i += 1) {
      dot += a[i] * b[i]
      na += a[i] * a[i]
      nb += b[i] * b[i]
    }
    return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1)
  }
  const [a, b, c] = data.data.map((d) => d.embedding)
  console.log('同类(前端×前端)余弦:', cosine(a, c).toFixed(4))
  console.log('异类(前端×销售)余弦:', cosine(a, b).toFixed(4))
}

main().catch((e) => console.error('探测失败：', e && e.message))
