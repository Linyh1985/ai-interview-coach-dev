// 评分关键词命中：字面包含优先，字面未命中时再用真语义向量相似度兜底。
// 设计原则（守住合规边界）：
// 1. 相似度只作为「关键词是否命中」的判据之一；评分权重、区间与状态推进仍由规则决定。
// 2. embedding 未配置 / 超时 / 报错时自动退化为纯字面命中，主流程不中断。
// 3. 字面已命中的关键词不再重复请求向量；回答文本只向量化一次。

const embeddingClient = require('./embeddingClient')

// 语义命中阈值：bge-m3 归一化向量点积（余弦）；取值偏保守，避免把无关词误判为命中抬高分数
const SIM_THRESHOLD = 0.62

// 向量已 L2 归一化，点积即余弦相似度
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * (b[i] || 0), 0)

const literalHits = (text, keywords) => keywords.filter((k) => text.includes(k))

/**
 * 返回回答命中的关键词集合（字面优先；字面未命中再用语义相似度兜底）。
 * @param {string} answer 考生回答
 * @param {string[]} keywords 维度 / 岗位关键词
 * @param {number} threshold 相似度阈值
 * @returns {Promise<string[]>} 命中的关键词
 */
async function matchedKeywords(answer, keywords = [], threshold = SIM_THRESHOLD) {
  const text = String(answer || '').trim()
  const list = (keywords || []).filter(Boolean)
  if (!text || !list.length) return []

  const literal = literalHits(text, list)
  const rest = list.filter((k) => !literal.includes(k))
  if (!rest.length) return literal

  const emb = await embeddingClient.embedBatch([text, ...rest])
  // 向量不可用：退化纯字面命中
  if (!emb || !emb.vectors[0]) return literal

  const answerVec = emb.vectors[0]
  const semantic = rest.filter((_, i) => dot(answerVec, emb.vectors[i + 1]) >= threshold)
  return [...literal, ...semantic]
}

/**
 * 回答是否命中任一关键词（字面或语义）
 */
async function semanticHitAny(answer, keywords = [], threshold = SIM_THRESHOLD) {
  const hits = await matchedKeywords(answer, keywords, threshold)
  return hits.length > 0
}

module.exports = { matchedKeywords, semanticHitAny, SIM_THRESHOLD }
