/**
 * JD（岗位描述）结构化抽取
 * ---------------------------------------------------------------------
 * 为什么不让出题环节直接读 JD 原文：
 *   招聘 JD 动辄 2000–4000 字，混着公司介绍、福利、投递方式。
 *   直接塞进出题 prompt 会挤掉简历与追问上下文，且每次追问都重复付费。
 *   所以开考时做一次抽取，压成 8 条以内的要求，后续全程复用这份结构化结果。
 *
 * 失败策略：未配置模型 / 超时 / 解析失败 / 有效要求不足 3 条 → 返回 null，
 * 调用方按「无 JD」走原有链路，主流程绝不中断。
 */

const llmClient = require('./llmClient.js')

const MAX_RAW = 3000

// 从模型输出里剥离 ```json``` 代码块并解析首个 JSON 对象
function parseJson(text) {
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

const toList = (v, limit, maxLen) => {
  if (!Array.isArray(v)) return []
  return v
    .map((x) => String(x == null ? '' : x).replace(/\s+/g, ' ').trim())
    .filter((x) => x.length > 1)
    .map((x) => x.slice(0, maxLen))
    .slice(0, limit)
}

// —— 把模型改写过的一条要求落回 JD 原句 ——
// 模型很爱把「有销售或服务类实习经历优先」压成「有销售类实习经历」，
// 这样报告里说「因为 JD 要求这条」时，用户在原文里搜不到，等于自己拆自己的台。
// 这里按分号/句号/换行切出候选原句，取和这条要求最像的一句，直接截取原文返回。
const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()【】\[\]「」《》<>·—\-_/\\+&|]/g, '')

const cov = (a, b) => {
  const x = norm(a)
  const y = norm(b)
  if (!x || !y) return 0
  if (y.includes(x)) return 1
  let hit = 0
  let total = 0
  for (let i = 0; i + 2 <= x.length; i++) {
    total += 1
    if (y.includes(x.slice(i, i + 2))) hit += 1
  }
  return total ? hit / total : 0
}

const clausePool = (text) =>
  String(text || '')
    .split(/[\n；;。]/)
    .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 4)

const groundReq = (req, pool, used) => {
  let best = { text: '', score: 0 }
  pool.forEach((cand) => {
    if (used && used.has(cand)) return
    const s = Math.max(cov(req, cand), cov(cand, req))
    if (s > best.score) best = { text: cand, score: s }
  })
  // 0.5 是「至少一半二字组对得上」：够把改写句接回原句，又不会把完全无关的句子硬贴上来
  if (best.score < 0.5) return String(req || '').trim()
  if (used) used.add(best.text)
  return best.text.slice(0, 60)
}

// 同一条原句只能被认领一次，否则两条要求会变成同一句，序号也就分不清了
const groundList = (list, pool, used) => list.map((r) => groundReq(r, pool, used))

/**
 * 把 JD 原文压成结构化要求
 * @param {string} raw JD 原文
 * @returns {Promise<object|null>}
 */
async function parseJd(raw) {
  const text = String(raw || '').replace(/\r/g, '').trim()
  // 太短的多半是岗位名，不值得多花一次模型调用
  if (text.length < 20) return null
  if (!llmClient.isLlmConfigured()) return null

  const clipped = text.slice(0, MAX_RAW)

  const system = [
    '你是招聘需求分析器。任务是把一段招聘 JD 拆成结构化的岗位要求，供后续面试出题使用。',
    '只提取 JD 里明确写出的内容，不要推测、不要补充行业常识、不要复述公司介绍与福利待遇。',
    '要求必须具体到能被面试提问的程度：写「熟悉 Vue3 组合式 API 与状态管理」，不要写「有前端经验」。',
    '尽量照抄 JD 原句，只删修饰语、不要换同义词；换词会导致后面无法在原文里核对。',
  ].join('')

  const user = [
    `JD 原文：\n${clipped}`,
    '',
    '请输出一个 JSON 对象，不要输出任何其他文字或代码块标记：',
    '{"role":"岗位名称","must":["硬性要求"],"nice":["加分项"],"keywords":["技术栈或工具名"],"responsibilities":["核心职责关键词"]}',
    '',
    '字段约束：',
    '- role：岗位名称，15 字以内；JD 没写就用最贴近的叫法。',
    '- must：硬性要求（学历、年限、必备技能、必须做过的事），最多 6 条，每条 30 字以内。',
    '- nice：加分项，最多 4 条，每条 20 字以内；**不得与 must 重复或同义**，JD 没写加分项就给空数组。',
    '- keywords：技术栈、工具、业务领域名词，最多 8 个，每个 12 字以内。',
    '- responsibilities：核心职责，最多 4 条，每条 20 字以内。',
  ].join('\n')

  let content = null
  try {
    content = await llmClient.chatCompletion(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { timeoutMs: 30000, maxTokens: 800, scene: 'jd_parse' },
    )
  } catch (e) {
    console.warn('[JD] 调用模型失败，按无 JD 处理：', (e && e.message) || e)
    return null
  }

  const obj = parseJson(content)
  if (!obj || typeof obj !== 'object') {
    console.warn('[JD] 输出无法解析，按无 JD 处理')
    return null
  }

  const jd = {
    role: String(obj.role || '').replace(/\s+/g, ' ').trim().slice(0, 20),
    must: toList(obj.must, 6, 60),
    nice: toList(obj.nice, 4, 40),
    keywords: toList(obj.keywords, 8, 24),
    responsibilities: toList(obj.responsibilities, 4, 40),
  }

  // 要求落回原句：报告里引用的每一条都必须能在 JD 原文搜到
  const pool = clausePool(clipped)
  const used = new Set()
  jd.must = groundList(jd.must, pool, used)
  jd.nice = groundList(jd.nice, pool, used)

  const demandCount = jd.must.length + jd.nice.length
  if (demandCount < 3) {
    console.warn(`[JD] 有效要求仅 ${demandCount} 条，按无 JD 处理`)
    return null
  }

  return jd
}

module.exports = { parseJd }
