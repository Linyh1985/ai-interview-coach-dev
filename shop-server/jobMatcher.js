/**
 * 岗位匹配度评估（阶段五 5.3）
 * ---------------------------------------------------------------------
 * 目标：回答「这份简历投这个岗，够不够格」，而不是再给一个虚高的总分。
 *
 * 两条硬约束：
 *   1. 每条结论必须能指回简历原文。模型给出的 evidence 会做子串校验，
 *      在简历（或本场回答）里找不到就降级为「未体现」——宁可判低，不许凭空判满足。
 *   2. 只判三档（满足 / 部分满足 / 未体现），不给单一百分比。
 *      百分比看着专业，但分母是拍出来的，答辩时最容易被问穿。
 *
 * 失败策略：未配置模型 / 解析失败 / 条目对不上 → 返回 null，报告里整块不展示。
 */

const llmClient = require('./llmClient.js')

const LEVELS = ['满足', '部分满足', '未体现']

// 归一化：去空白与标点，用于 evidence 的原文校验
const normalize = (s) =>
  String(s || '')
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()【】\[\]「」《》<>·—\-_/\\+&|]/g, '')

// 证据校验：先逐字比对；不中再退一步看有没有连续 10 字能对上。
// 容忍模型改标点、少抄一个虚词，但整句编造过不了这关。
const evidenceFound = (evidence, hay) => {
  const n = normalize(evidence)
  if (!n || !hay) return false
  if (hay.includes(n)) return true
  const win = 10
  if (n.length <= win) return false
  for (let i = 0; i + win <= n.length; i++) {
    if (hay.includes(n.slice(i, i + win))) return true
  }
  return false
}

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

/**
 * @param {object} opts
 * @param {object} opts.jd          JD 结构化结果 { role, must, nice, keywords }
 * @param {string} opts.resumeText  简历原文
 * @param {string} opts.answersText 本场回答拼接（作为补充证据来源）
 * @returns {Promise<object|null>}
 */
async function matchJd({ jd, resumeText, answersText = '' }) {
  if (!jd || (!jd.must?.length && !jd.nice?.length)) return null
  if (!llmClient.isLlmConfigured()) return null

  const reqs = [
    ...(jd.must || []).map((t) => ({ tag: '必须', text: String(t).trim() })),
    ...(jd.nice || []).map((t) => ({ tag: '加分', text: String(t).trim() })),
  ].filter((r) => r.text)
  if (!reqs.length) return null

  const resume = String(resumeText || '').replace(/\s+/g, ' ').slice(0, 3000)
  if (!resume) return null

  const list = reqs.map((r, i) => `${i + 1}. [${r.tag}] ${r.text}`).join('\n')

  const system = [
    '你是招聘筛选环节的评估者。任务是对照岗位要求，判断候选人简历是否满足，并给出简历原文证据。',
    '判定标准：',
    '- 满足：简历中有明确对应的项目、技能或经历，能指出具体那一句。',
    '- 部分满足：简历只沾到边缘（相关课程、浅层接触、相近但不同方向），不足以证明能上手。',
    '- 未体现：简历里找不到对应内容。',
    '宁可判低不判高：只有关键词、没有对应经历，一律算「部分满足」或「未体现」。',
  ].join('\n')

  const user = [
    `岗位：${jd.role || '目标岗位'}`,
    `岗位要求：\n${list}`,
    `候选人简历原文：\n${resume}`,
    answersText ? `候选人在模拟面试中的回答（仅作补充，不能替代简历证据）：\n${String(answersText).slice(0, 1200)}` : '',
    '',
    '对每一条要求输出判定，只输出一个 JSON 对象，不要输出其他文字或代码块标记：',
    '{"items":[{"i":1,"level":"满足|部分满足|未体现","evidence":"简历原文照抄，60 字以内"}]}',
    '要求：',
    '- i 必须对应上面的编号，不得遗漏任何一条。',
    '- level 只能是三个值之一。',
    '- evidence 必须从简历原文里逐字摘抄一句，不得改写、不得概括、不得拼接；未体现时 evidence 填空字符串。',
  ]
    .filter(Boolean)
    .join('\n')

  let content = null
  try {
    content = await llmClient.chatCompletion(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { timeoutMs: 60000, maxTokens: 1500, scene: 'job_match' },
    )
  } catch (e) {
    console.warn('[JDMatch] 调用模型失败，报告不展示匹配度：', (e && e.message) || e)
    return null
  }

  const obj = parseJson(content)
  if (!obj || !Array.isArray(obj.items)) {
    console.warn('[JDMatch] 输出无法解析，报告不展示匹配度')
    return null
  }

  const byIndex = new Map()
  obj.items.forEach((it) => {
    const i = Number(it && it.i)
    if (Number.isInteger(i) && i >= 1 && i <= reqs.length) byIndex.set(i, it)
  })

  const normResume = normalize(resume)
  const normAnswers = normalize(answersText)

  const items = reqs.map((req, idx) => {
    const raw = byIndex.get(idx + 1) || {}
    let level = LEVELS.includes(raw.level) ? raw.level : '未体现'
    let evidence = String(raw.evidence || '').replace(/\s+/g, ' ').trim().slice(0, 80)

    // 原文校验：证据必须真的出现在简历或回答里，否则不允许判「满足」
    if (level !== '未体现') {
      const found = evidenceFound(evidence, normResume) || evidenceFound(evidence, normAnswers)
      if (!found) {
        level = '未体现'
        evidence = ''
      }
    }
    if (level === '未体现') evidence = ''
    return { tag: req.tag, requirement: req.text, level, evidence }
  })

  // 结论口径：只看硬性要求。加分项缺失不算硬伤，只作为补充展示
  const mustItems = items.filter((it) => it.tag === '必须')
  const basis = mustItems.length ? mustItems : items
  const total = basis.length
  const met = basis.filter((it) => it.level === '满足').length
  const partial = basis.filter((it) => it.level === '部分满足').length
  const missing = basis.filter((it) => it.level === '未体现').length

  let verdict = '匹配度较高'
  if (met === 0) verdict = '暂不匹配'
  else if (met < total * 0.5 || missing >= 2) verdict = '存在明显缺口'

  return {
    role: jd.role || '',
    verdict,
    summary: { total, met, partial, missing },
    items,
  }
}

module.exports = { matchJd }
