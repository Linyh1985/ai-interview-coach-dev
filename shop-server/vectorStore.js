/**
 * 内存向量库（RAG 的「检索」环节）
 * ---------------------------------------------------------------------
 * 演示环境用数组存向量，逐条计算余弦相似度，取 TopK。
 * 真实项目可替换为 Milvus / Pinecone / pgvector，接口保持一致：
 *   add(item, vector) → 入库
 *   search(vector, topK) → 相似度最高的 topK 条
 */

// 余弦相似度：向量已 L2 归一化，点积即余弦值
const cosineSimilarity = (a, b) => {
  let dot = 0
  for (let i = 0; i < a.length; i += 1) dot += a[i] * b[i]
  return dot
}

class InMemoryVectorStore {
  constructor() {
    this.items = []
  }

  // 清空索引
  clear() {
    this.items = []
  }

  /**
   * 向量入库
   * @param {object} item 原始数据（题目对象）
   * @param {number[]} vector 该数据的向量
   */
  add(item, vector) {
    this.items.push({ item, vector })
  }

  /**
   * 相似度检索
   * @param {number[]} queryVector 查询向量
   * @param {number} topK 返回条数
   * @returns {{ item: object, score: number }[]}
   */
  search(queryVector, topK = 5) {
    return this.items
      .map(({ item, vector }) => ({
        item,
        score: Number(cosineSimilarity(queryVector, vector).toFixed(4)),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, topK)
  }
}

module.exports = { InMemoryVectorStore, cosineSimilarity }
