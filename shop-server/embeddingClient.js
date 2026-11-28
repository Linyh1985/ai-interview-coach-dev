// 真语义向量调用封装（OpenAI 兼容 /embeddings）
// 设计原则与 llmClient 一致：
// 1. 未配置 / 超时 / 限流 / 余额不足 / 结构不符时一律返回 null，由调用方回退本地哈希向量，主流程不中断。
// 2. 不抛异常到业务层；Key 只从环境变量读取，日志不打印明文 Key。
// 3. 题库向量进程内缓存，避免同一条文本重复请求外部接口。

const config = require('./config')

const emb = config.embedding

// 单条文本 → L2 归一化向量
const l2Normalize = (vector) => {
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0))
  if (norm === 0) return vector
  return vector.map((v) => v / norm)
}

// 是否已具备真实调用条件
function isEmbeddingConfigured() {
  return Boolean(
    emb.enabled && emb.apiKey && emb.baseUrl && emb.model,
  )
}

// 进程内缓存：key = model:text
const vectorCache = new Map()

/**
 * 批量文本 → 真语义向量
 * @param {string[]} texts
 * @returns {Promise<{ vectors: number[][], source: 'api' } | null>}
 *          成功返回归一化向量数组；任一异常返回 null
 */
async function embedBatch(texts) {
  if (!isEmbeddingConfigured()) return null

  const clean = (texts || []).map((t) => String(t || '').trim()).filter(Boolean)
  if (!clean.length) return null

  // 先查缓存，命中的不进本次请求
  const pendingIdx = []
  const vectors = new Array(clean.length).fill(null)
  clean.forEach((text, i) => {
    const key = `${emb.model}:${text}`
    const cached = vectorCache.get(key)
    if (cached) vectors[i] = cached
    else pendingIdx.push(i)
  })

  if (pendingIdx.length) {
    const baseUrl = emb.baseUrl.replace(/\/+$/, '')
    const url = `${baseUrl}/embeddings`
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), emb.timeoutMs)

    // bge 系列固定维度，不支持 Matryoshka 压缩；dimensions<=0 时不带该字段
    const payload = {
      model: emb.model,
      input: pendingIdx.map((i) => clean[i]),
    }
    if (emb.dimensions > 0) payload.dimensions = emb.dimensions

    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${emb.apiKey}`,
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      })

      if (!resp.ok) {
        console.warn('[EMBED] 接口返回非 200：', resp.status)
        return null
      }
      const data = await resp.json()
      const list = (data && data.data) || []
      if (list.length !== pendingIdx.length) {
        console.warn('[EMBED] 返回向量条数与请求不符，降级本地向量')
        return null
      }

      pendingIdx.forEach((targetIdx, k) => {
        const raw = list[k] && list[k].embedding
        if (!Array.isArray(raw) || !raw.length) throw new Error('向量结构不符')
        const normalized = l2Normalize(raw)
        vectors[targetIdx] = normalized
        vectorCache.set(`${emb.model}:${clean[targetIdx]}`, normalized)
      })
    } catch (err) {
      const reason = err && err.name === 'AbortError' ? '超时' : (err && err.message) || '未知错误'
      console.warn('[EMBED] 调用失败，降级本地哈希向量：', reason)
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  if (vectors.some((v) => !v)) return null
  return { vectors, source: 'api' }
}

// 单条向量化（包装批量接口）；不可用返回 null
async function embedOne(text) {
  const batch = await embedBatch([text])
  return batch ? batch.vectors[0] : null
}

// 状态自检（不返回 Key 明文）
function status() {
  return {
    enabled: emb.enabled,
    configured: isEmbeddingConfigured(),
    model: emb.model || '',
    dimensions: emb.dimensions,
  }
}

module.exports = {
  isEmbeddingConfigured,
  embedBatch,
  embedOne,
  status,
}
