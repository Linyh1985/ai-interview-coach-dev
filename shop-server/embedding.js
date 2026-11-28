/**
 * 轻量 embedding 模块（RAG 的「向量化」环节）
 * ---------------------------------------------------------------------
 * 演示环境不引入真正的 embedding 模型，这里用「哈希 + 词频权重」模拟：
 *   1. 分词：英文按单词、中文按「单字 + 二元组」切分
 *   2. 哈希：把每个 token 映射到固定维度的向量槽位
 *   3. 加权：词频取对数（TF），出现越多权重越高
 *   4. 归一化：L2 归一化，方便后续直接用点积算余弦相似度
 *
 * 这样一个词的语义虽然不被真正理解，但「同样词出现的越多、越相似」，
 * 足以支撑题库检索的演示效果，也便于在报告中说明检索层的作用。
 */

const DIM = 256

// 字符串哈希：把 token 稳定映射到 [0, DIM) 的槽位
const hashToken = (token) => {
  let hash = 0
  for (let i = 0; i < token.length; i += 1) {
    hash = (hash * 31 + token.charCodeAt(i)) >>> 0
  }
  return hash % DIM
}

// 面试高频近义词归一：同一组近义词映射到统一标记，避免换个说法就匹配不上
const SYNONYM_GROUPS = [
  { terms: ['开发过', '做过', '实现', '搭建', '实践', '开发'], tag: 'dev' },
  { terms: ['沟通', '协作', '配合', '团队', '合作'], tag: 'team' },
  { terms: ['优化', '提升', '改进', '改善'], tag: 'improve' },
  { terms: ['难点', '故障', '缺陷', '问题', 'bug'], tag: 'problem' },
  { terms: ['接口', '请求', '调用'], tag: 'api' },
  { terms: ['组件', '模块', '部件'], tag: 'component' },
]

// 短语归一：长词优先替换，避免子串先被吃掉
const normalizeSynonyms = (lowerText) => {
  let text = lowerText
  for (const group of SYNONYM_GROUPS) {
    const terms = [...group.terms].sort((a, b) => b.length - a.length)
    for (const term of terms) {
      text = text.split(term).join(group.tag)
    }
  }
  return text
}

// 分词：英文单词 + 中文单字/二元组
const tokenize = (text) => {
  const lower = normalizeSynonyms(String(text || '').toLowerCase())
  const tokens = []

  const words = lower.match(/[a-z0-9+#./-]{2,}/g) || []
  tokens.push(...words)

  const chinese = lower.replace(/[^\u4e00-\u9fa5]/g, ' ')
  chinese
    .split(/\s+/)
    .filter(Boolean)
    .forEach((segment) => {
      for (let i = 0; i < segment.length; i += 1) {
        tokens.push(segment[i])
        if (i < segment.length - 1) tokens.push(segment.slice(i, i + 2))
      }
    })

  return tokens
}

/**
 * 文本 → 向量
 * @param {string} text
 * @returns {number[]} 归一化后的 256 维向量
 */
const embed = (text) => {
  const vector = new Array(DIM).fill(0)
  const tokens = tokenize(text)

  if (!tokens.length) return vector

  // 统计词频（TF）
  const freq = new Map()
  tokens.forEach((token) => {
    freq.set(token, (freq.get(token) || 0) + 1)
  })

  // 对数加权后累加到对应维度
  freq.forEach((count, token) => {
    const weight = 1 + Math.log(count)
    vector[hashToken(token)] += weight
  })

  // L2 归一化
  const norm = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0))
  return norm === 0 ? vector : vector.map((v) => v / norm)
}

module.exports = { embed, tokenize, DIM }
