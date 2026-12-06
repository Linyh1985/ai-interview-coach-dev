/**
 * 生成式面试出题器（B 阶段）
 * ---------------------------------------------------------------------
 * 职责：按简历画像与目标岗位，让大模型生成 8–12 道结构化面试题。
 * 设计原则：
 *   1. 生成失败（未配置 Key / 超时 / JSON 解析失败 / 题目数量不足）一律返回 null，
 *      由调用方回退到原有「题库 + 语义检索」路径，主流程不中断。
 *   2. 题目必须带 followPlan（三档追问方向），供对话环节逐层追问使用。
 *   3. 不编造简历里没有的经历：题干只围绕传入的简历与岗位关键词。
 */

const llmClient = require('./llmClient.js')

// 面试官人格：技术面偏实现与权衡，HR 面偏动机与协作
const PERSONA_TEXT = {
  tech: '技术面试官，关注技术选型、实现细节、指标与权衡取舍，会顺着回答往下追技术细节',
  hr: 'HR 面试官，关注求职动机、稳定性、团队协作方式与成长性，会顺着回答追问真实经历和反思',
}

const TYPE_WHITELIST = ['技术', '项目', '行为']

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

// 标准化单题结构，剔掉空题与超长题，字段做长度与类型收敛
function normalizeQuestions(list) {
  const out = []
  ;(list || []).forEach((item) => {
    if (!item || typeof item !== 'object') return
    const question = String(item.question || '').trim()
    if (question.length < 8 || question.length > 220) return

    const keywords = Array.isArray(item.keywords)
      ? item.keywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 8)
      : []
    const mustKeywords = Array.isArray(item.mustKeywords)
      ? item.mustKeywords.map((k) => String(k).trim()).filter(Boolean).slice(0, 8)
      : keywords

    const followPlan = Array.isArray(item.followPlan)
      ? item.followPlan.map((f) => String(f || '').trim()).filter(Boolean).slice(0, 3)
      : []

    // 阶段五：题目对应的 JD 要求原文片段，用于报告里交代「为什么问这道题」
    const jdRef = String(item.jdRef || '').replace(/\s+/g, ' ').trim().slice(0, 40)

    out.push({
      id: out.length + 1,
      type: TYPE_WHITELIST.includes(item.type) ? item.type : '技术',
      stage: String(item.stage || '能力考察').trim().slice(0, 12),
      roles: ['common'],
      stageRank: 1,
      question,
      keywords,
      mustKeywords: mustKeywords.length ? mustKeywords : keywords,
      followUps: [],
      followPlan,
      jdRef,
      gap: item.gap === true,
      generated: true,
    })
  })
  return out
}

/**
 * 生成面试题
 * @param {object} opts
 * @param {object} opts.profile    岗位画像 { position, keywords, highlights }
 * @param {string} opts.resumeText 简历原文
 * @param {'tech'|'hr'} opts.persona 面试官人格
 * @param {number} opts.count      期望题目数（8–12）
 * @returns {Promise<Array|null>}  题目数组；失败返回 null 由调用方回退
 */
async function generateQuestions({ profile, resumeText, persona = 'tech', count = 10, jd = null }) {
  if (!llmClient.isLlmConfigured()) return null

  const position = (profile && profile.position) || (jd && jd.role) || '目标岗位'
  const keywords = ((profile && profile.keywords) || []).join('、')
  const highlights = ((profile && profile.highlights) || []).join('、')
  const resume = String(resumeText || '').replace(/\s+/g, ' ').slice(0, 3000)
  const want = Math.min(12, Math.max(8, Number(count) || 10))

  // JD 要求逐条列出：出题时按「岗位要求 × 简历证据」交叉，而不是只看简历
  const mustList = (jd && jd.must) || []
  const niceList = (jd && jd.nice) || []
  const hasJd = !!(jd && (mustList.length || niceList.length))
  const jdBlock = hasJd
    ? [
        `岗位要求（来自招聘 JD，共 ${mustList.length + niceList.length} 条）：`,
        ...mustList.map((m, i) => `${i + 1}. [必须] ${m}`),
        ...niceList.map((m, i) => `${mustList.length + i + 1}. [加分] ${m}`),
      ].join('\n')
    : ''

  const system = [
    `你是一名${PERSONA_TEXT[persona] || PERSONA_TEXT.tech}，正在为「${position}」岗位设计一场模拟面试。`,
    '出题必须基于候选人简历里真实出现的项目、技能与经历，不得编造简历中没有的公司、数据或成果。',
    '题目要具体、可追问，避免「请做个自我介绍」这类空泛题；同一道题不要重复考察同一个点。',
    hasJd
      ? '候选人给了一份目标岗位的 JD，出题必须贴着这份 JD 来：优先考察 JD 明确要求的能力，而不是泛泛的通用面试题。'
      : '',
  ].join('')

  const user = [
    `简历原文：\n${resume || '（未提供，按岗位通用能力出题）'}`,
    `岗位关键词：${keywords || '未提供'}；简历亮点：${highlights || '未提供'}`,
    hasJd ? jdBlock : '',
    hasJd
      ? [
          '出题要求（严格按此分配，数量不达标视为不合格）：',
          '1) 必须正好 2 道「缺口题」：JD 明确要求、但简历里找不到对应经历或技能的点。题干直接问候选人这块的掌握程度、怎么补、或有没有接触过，不得暗示他已经做过。如果发现某条要求在简历里其实有对应经历，就换下一条要求，直到凑满 2 道。缺口题的 type 统一填「技术」。',
          '2) 至少 3 道「交叉题」：JD 要求 + 简历里有对应项目，往实现细节、指标和取舍上问。',
          '3) 其余题目围绕简历亮点与岗位动机展开。',
          '4) 每题给一个 jdRef 字段，填它对应的那条 JD 要求原文（不超过 30 字），优先照抄原句；与 JD 无关的题留空字符串。不要为了填满而硬凑，实在不对应就留空。',
          '5) 缺口题的 gap 填 true，其余填 false。',
        ].join('\n')
      : '',
    `请生成 ${want} 道题，难度递进：前 3 道为背景与动机热身，中间 4–5 道围绕简历里的项目和技术做深挖，最后 2 道考察反思与改进。`,
    '每题只写题干，不要解释、不要编号；题干要能直接问出口，30 字以内。',
    '只输出一个 JSON 对象，不要输出任何其他文字、标题或序号：',
    '{"questions":[{"type":"技术|项目|行为","stage":"阶段名","question":"题干","jdRef":"","gap":false}]}',
  ]
    .filter(Boolean)
    .join('\n')

  let content = null
  try {
    // 整场出题输出量大（8 道题 + 每题三档追问方向），沿用全局 15 秒会稳定超时
    content = await llmClient.chatCompletion(
      [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
      { timeoutMs: 60000, maxTokens: 3000 },
    )
  } catch (e) {
    console.warn('[GenQ] 调用模型失败，回退题库：', (e && e.message) || e)
    return null
  }

  const obj = parseJson(content)
  const list = normalizeQuestions(obj && obj.questions)
  if (list.length < 8) {
    console.warn('[GenQ] 有效题目不足 8 道（' + list.length + '），回退题库')
    return null
  }
  // 模型可能多给几道，按请求数量截断，避免一场面试轮次过长
  return list.slice(0, want)
}

module.exports = { generateQuestions, PERSONA_TEXT }
