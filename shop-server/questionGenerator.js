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

// 归一化：去掉空白与标点，用于「JD 要求是否已被简历覆盖」的比对
const normalizeText = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()【】\[\]「」《》<>·—\-_/\\+&|]/g, '')

// 覆盖率：把 JD 要求片段切成二字组，看有多少能在简历里找到。
// 用于把「缺口」从模型的主观标记改成可复核的判定——同一个词都没有才算缺口。
const coverage = (ref, hay) => {
  const r = normalizeText(ref)
  const h = normalizeText(hay)
  if (!r || !h) return 0
  if (h.includes(r)) return 1
  if (r.length < 4) return h.includes(r) ? 1 : 0
  let hit = 0
  let total = 0
  for (let i = 0; i + 2 <= r.length; i++) {
    total += 1
    if (h.includes(r.slice(i, i + 2))) hit += 1
  }
  return total ? hit / total : 0
}

// 把模型随手写的 jdRef 吸附到 JD 原文要求上：
// 双向二字组覆盖度取大，≥0.6 才认；认不上就清空。
// 宁可不说「为什么问这道题」，也不拿一句 JD 里没有的话去糊用户。
const snapJdRef = (ref, reqTexts) => {
  if (!ref || !reqTexts.length) return { text: '', score: 0 }
  let best = { text: '', score: 0 }
  reqTexts.forEach((req) => {
    const s = Math.max(coverage(ref, req), coverage(req, ref))
    if (s > best.score) best = { text: req, score: s }
  })
  if (best.score < 0.6) return { text: '', score: best.score }
  return { text: best.text.replace(/\s+/g, ' ').trim().slice(0, 40), score: best.score }
}

// 要求里常有「销售或服务类」这种并列，整体覆盖率会被拉低，误判成缺口。
// 按「或 / 和 / 与 / 、/ 及」拆成几个候选，取覆盖最高的那个。
const coverageAny = (ref, hay) => {
  const parts = String(ref || '').split(/[或和与、及/]/).map((s) => s.trim()).filter((s) => s.length >= 2)
  if (!parts.length) return coverage(ref, hay)
  return Math.max(...parts.map((p) => coverage(p, hay)))
}

// 命中词数：要求里的二字组有多少个在简历里出现过（去掉「能力/要求/优先」这类到处都有的词）。
// 覆盖率适合长句，但「有销售或服务类实习经历」对「食品销售实习」只有 0.17，
// 会把人明明有的经历判成缺口；命中数 ≥2 就认为简历确实写到了。
const STOP_BIGRAMS = new Set(['能力', '要求', '优先', '熟悉', '了解', '具备', '相关', '工作', '经验', '以上', '以及', '能够', '接受', '负责', '参与'])
const hitCount = (ref, hay) => {
  const r = normalizeText(ref)
  const h = normalizeText(hay)
  if (!r || !h) return 0
  const seen = new Set()
  for (let i = 0; i + 2 <= r.length; i++) {
    const g = r.slice(i, i + 2)
    if (STOP_BIGRAMS.has(g)) continue
    if (h.includes(g)) seen.add(g)
  }
  return seen.size
}

// 简历是否真的覆盖了这条要求
const isCovered = (ref, resume) => coverageAny(ref, resume) >= 0.5 || hitCount(ref, resume) >= 2

// 标准化单题结构，剔掉空题与超长题，字段做长度与类型收敛
function normalizeQuestions(list, resumeText = '', jdReqs = []) {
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

    // 阶段五：题目对应的 JD 要求，用于报告里交代「为什么问这道题」。
    // 优先用模型写的原文片段吸附到结构化要求上；模型只给了序号时按序号取。
    // 序号只在范围内才认——实测模型会编出超范围的序号，硬取会挂错要求。
    const rawIdx = Number(item.jdRefIdx)
    const rawRef = String(item.jdRef || '').replace(/\s+/g, ' ').trim().slice(0, 60)
    let jdRef = ''
    let jdRefScore = 0
    if (process.env.GENQ_NO_SNAP === '1') {
      // 消融开关：不做原文吸附，模型写什么就是什么，用于测量吸附环节的增益
      jdRef = rawRef
      jdRefScore = rawRef ? 1 : 0
    } else {
      const snapped = snapJdRef(rawRef, jdReqs)
      if (snapped.text) {
        jdRef = snapped.text
        jdRefScore = snapped.score
      } else if (Number.isInteger(rawIdx) && rawIdx >= 1 && rawIdx <= jdReqs.length) {
        jdRef = String(jdReqs[rawIdx - 1]).slice(0, 40)
        jdRefScore = 1
      }
      // 模型没给序号也没给原文时，用题干再反查一次（阈值 0.7 很高，只有几乎复述才挂）。
      if (!jdRef && jdReqs.length) {
        const fromQuestion = snapJdRef(question, jdReqs)
        if (fromQuestion.score >= 0.7) {
          jdRef = fromQuestion.text
          jdRefScore = fromQuestion.score
        }
      }
    }
    // 最后一道闸：题干和这条要求至少得有一个词沾边，一个二字组都不重合就清空。
    // 只用「重合比例」会误杀：题目问「销售实习怎么谈客户」，要求写「有销售或服务类实习经历」，
    // 比例被长句稀释到 0.1 以下，但其实明显相关。这里只拦完全沾不上的（如问「四维评分」
    // 却挂「沟通表达能力强」），不拦转述。
    // 消融开关 GENQ_NO_GATE=1：关掉这道闸，用于测量误挂率与误杀率的权衡
    if (jdRef && process.env.GENQ_NO_GATE !== '1') {
      const rel = Math.max(coverage(question, jdRef), coverage(jdRef, question))
      if (rel <= 0) {
        jdRef = ''
        jdRefScore = 0
      }
    }

    // 缺口题判定改成「模型标记 + 简历覆盖度复核」：
    // 模型说缺、但简历里其实写到了 → 不算缺口，避免冤枉候选人；
    // 覆盖率/命中数留着，后面用来补足缺口题、以及排序取最缺的。
    const cover = jdRef ? coverageAny(jdRef, resumeText) : 0
    const hits = jdRef ? hitCount(jdRef, resumeText) : 0
    const gap = item.gap === true && Boolean(jdRef) && !isCovered(jdRef, resumeText)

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
      jdRefScore,
      jdCover: cover,
      jdHits: hits,
      jdCovered: jdRef ? isCovered(jdRef, resumeText) : false,
      gap,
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
          '4) 每题给一个 jdRef 字段：从上面「岗位要求」列表里挑那条对应的要求，照抄原句（不超过 30 字），不要改写、不要合并两条；交叉题和缺口题必须填，与 JD 无关的动机/反思题填空字符串。',
          '5) 缺口题的 gap 填 true，其余填 false。填的 jdRef 必须真的是这道题在考的点，不要把无关要求硬安上去。',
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
      // temperature 压低：同一份简历 + 同一份 JD 应该出大差不差的题，
      // 否则「同一输入两次」题面全变（离线评测 Jaccard=0），答辩时也不好解释。
      // 追问仍走全局温度，保留自然度。
      { timeoutMs: 60000, maxTokens: 3000, scene: 'question_gen', temperature: 0.35 },
    )
  } catch (e) {
    console.warn('[GenQ] 调用模型失败，回退题库：', (e && e.message) || e)
    return null
  }

  const obj = parseJson(content)
  if (process.env.GENQ_DEBUG) {
    try {
      console.log('[GenQ][raw]', JSON.stringify(((obj && obj.questions) || []).map((q) => ({ idx: q.jdRefIdx, ref: q.jdRef, q: String(q.question || '').slice(0, 16) }))))
    } catch (e) {}
  }
  const jdReqs = [...mustList, ...niceList].filter((r) => String(r || '').trim())
  const list = normalizeQuestions(obj && obj.questions, resume, jdReqs)
  if (list.length < 8) {
    console.warn('[GenQ] 有效题目不足 8 道（' + list.length + '），回退题库')
    return null
  }
  // 模型可能多给几道，按请求数量截断，避免一场面试轮次过长
  const picked = list.slice(0, want)

  // 缺口题兜底：贴了 JD 的场次尽量往 2 道补，避免「同样输入这次 0 道、下次 3 道」。
  // 只从「带 jdRef 且简历确实没覆盖」的题里补；简历真写到了就不硬凑。
  // 消融开关 GENQ_NO_GAP=1：整段跳过，用于测量缺口题闭环的增益
  if (jd && mustList.length && process.env.GENQ_NO_GAP !== '1') {
    const gapCount = picked.filter((q) => q.gap).length
    if (gapCount < 2) {
      picked
        .filter((q) => !q.gap && q.jdRef && !q.jdCovered)
        .sort((a, b) => (a.jdCover || 0) - (b.jdCover || 0))
        .slice(0, 2 - gapCount)
        .forEach((q) => { q.gap = true })
    } else if (gapCount > 2) {
      picked
        .filter((q) => q.gap)
        .sort((a, b) => (b.jdCover || 0) - (a.jdCover || 0))
        .slice(0, gapCount - 2)
        .forEach((q) => { q.gap = false })
    }

    // 还差几道就按「简历确实没覆盖的要求」直接补题。
    // 模型有时整场不写 jdRef，靠前面的兜底补不出来；这里直接用 JD 原句生成缺口题，
    // 替换掉末尾的普通题，保证每场 JD 面试都能碰到真正的短板，而不是碰运气。
    const still = 2 - picked.filter((q) => q.gap).length
    if (still > 0) {
      const usedRefs = new Set(picked.filter((q) => q.gap && q.jdRef).map((q) => q.jdRef))
      const cands = jdReqs
        .filter((r) => !usedRefs.has(String(r).slice(0, 40)) && !isCovered(r, resume))
        .sort((a, b) => coverageAny(a, resume) - coverageAny(b, resume))
      let slot = picked.length - 1
      let nth = 0
      for (const r of cands.slice(0, still)) {
        while (slot >= 0 && picked[slot].gap) slot--
        if (slot < 0) break
        const req = String(r).replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').slice(0, 30)
        // 两道兜底题换着说法，别在一场面试里复读同一句模板
        const ask = nth % 2 === 0
          ? `JD 要求「${req}」，你目前是什么水平？打算怎么补？`
          : `「${req}」这块，你在课程或项目里接触过吗？没做过的话准备怎么补？`
        picked[slot] = {
          ...picked[slot],
          type: '技术',
          stage: '能力考察',
          question: ask,
          keywords: [],
          mustKeywords: [],
          jdRef: String(r).slice(0, 40),
          jdRefScore: 1,
          jdCover: coverageAny(r, resume),
          jdHits: hitCount(r, resume),
          jdCovered: false,
          gap: true,
        }
        nth++
        slot--
      }
    }
  }
  return picked
}

module.exports = { generateQuestions, PERSONA_TEXT }
