/**
 * 简历诊断：四维规则打分（完整度 / 量化成果 / 岗位覆盖 / 表达清晰度）
 * ---------------------------------------------------------------------
 * 设计原则（与出题环节共享同一套「证据可回溯」思路）：
 *   1. 四个维度的分数全部由规则计算，不经过模型采样。
 *      同一份简历、同一份 JD，得分恒定，可回归、可复现、可在论文里列表格。
 *   2. 每一条扣分都要给出证据：缺哪一节、哪条 JD 要求没覆盖、哪句话是空话、
 *      哪句缺少数字。前端把证据原样展示，答辩时能逐条追溯到原文。
 *   3. 模型只负责把「分数 + 证据」写成自然语言建议；模型不可用时回退模板，
 *      诊断本身不降级（与出题、追问的降级策略保持一致）。
 *
 * 维度与权重：完整度 25 / 量化成果 30 / 岗位覆盖 30 / 表达清晰度 15
 * 权重依据：HR 筛简历时最先看「经历是否完整、成果是否可量化、是否对得上岗位」，
 * 语言表达影响最小，故给最低权重。
 */

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

// 技能词锚点：复用简历解析器的技能词典，保证「诊断」与「画像」用同一套词表
let SKILL_DICT = []
try {
  SKILL_DICT = require('./resumeParser').SKILL_DICT || []
} catch (e) {
  SKILL_DICT = []
}

const TECH_TERMS = [
  ...SKILL_DICT,
  '数据分析', '数据可视化', '用户调研', '竞品分析', '项目管理', '需求分析',
  '内容运营', '活动策划', '社群运营', '短视频', '直播', '文案', '剪辑',
  '客户开发', '商务谈判', '渠道拓展', '门店管理', '库存管理', '陈列',
  'Excel', 'Word', 'PPT', 'PowerPoint', 'Photoshop', 'PS', 'Figma',
  'SQL', 'MySQL', 'Redis', 'MongoDB', 'Linux', 'Git', 'Docker', 'Nginx',
  'Java', 'C++', 'C#', 'Go', 'PHP', 'Node', 'Express', 'Spring', 'Vue',
  'React', 'TypeScript', 'JavaScript', 'HTML', 'CSS', 'Webpack', 'Vite',
  'Python', 'Pandas', 'NumPy', 'PyTorch', 'TensorFlow', 'scikit-learn',
  '机器学习', '深度学习', '自然语言处理', '计算机视觉', '大模型', '提示词',
  '自动化测试', '测试用例', '性能测试', '接口测试', 'Postman', 'Selenium',
  '招聘', '绩效考核', '薪酬核算', '员工关系', '培训', '考勤',
  '会计', '审计', '对账', '报税', '发票', '成本核算',
  '教务', '课程顾问', '续费', '转化', '客户维护', '投诉处理',
]

// 章节识别：先用「行级标题」判定，标题行没命中再看正文出现次数（>=3 次视为有该章节）
// 标题行限制 18 字，避免把正文里带「项目」两字的长句误判成章节
const SECTIONS = [
  { key: 'edu', label: '教育背景', weight: 1.2, kw: ['教育背景', '教育经历', '学历', '本科', '专科', '硕士', '博士', '大学', '学院', '学校'] },
  { key: 'exp', label: '实习/工作经历', weight: 1.4, kw: ['实习经历', '工作经历', '实习', '任职', '在职', '工作单位', '实践经历'] },
  { key: 'proj', label: '项目经历', weight: 1.0, kw: ['项目经历', '项目经验', '项目', '作品集', '竞赛'] },
  { key: 'skill', label: '专业技能', weight: 1.2, kw: ['专业技能', '技能特长', '技能', '证书', '资格证', '掌握', '熟悉', '精通'] },
  { key: 'award', label: '成果/获奖', weight: 0.6, kw: ['获奖', '荣誉', '奖学金', '业绩', '成果', '表彰', '优秀'] },
  { key: 'self', label: '自我评价', weight: 0.4, kw: ['自我评价', '个人评价', '自我介绍', '个人优势', '职业规划'] },
]
const SECTION_WEIGHT_SUM = SECTIONS.reduce((s, x) => s + x.weight, 0)

// 结果型动词：用于找出「经历句」，作为量化密度的分母
const RESULT_VERBS = ['负责', '主导', '参与', '协助', '完成', '推动', '优化', '搭建', '提升', '增长', '降低', '达成', '落地', '策划', '组织', '维护', '开发', '设计', '管理', '实现', '编写', '上线', '交付', '对接', '联调', '统筹', '推进', '跟进', '转化', '撰写', '产出', '合作']

// 数字 + 量词：只认业务量词，不认「2023 年」这类年份，避免日期被当成量化成果
const NUMBER_RE = /(\d+(?:\.\d+)?)\s*(%|％|万元|万|元|人|名|位|单|笔|个|次|场|天|小时|分钟|台|套|篇|份|家|所|倍|条|张|项|门|公里|km)/g

// 空话词：HR 最反感的一类表述，命中越多说明可验证信息越少
const CLICHES = ['认真负责', '积极主动', '吃苦耐劳', '团队精神', '良好的沟通能力', '较强的学习能力', '较强的工作能力', '熟练使用办公软件', '有一定的', '具备良好的']

const splitSentences = (text) =>
  String(text)
    .split(/[。；;！!？?\n]+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 4)

const countOccurrences = (text, words) => {
  let n = 0
  for (const w of words) {
    let idx = 0
    while ((idx = text.indexOf(w, idx)) !== -1) {
      n += 1
      idx += w.length
    }
  }
  return n
}

// ---------- 维度一：完整度 ----------
function scoreCompleteness(resumeText) {
  const lines = resumeText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const hit = []
  const missing = []
  for (const sec of SECTIONS) {
    // 标题判定：行首就是章节词（PDF 抽出来的简历常把标题和内容压在同一行），
    // 或整行不超过 18 字且含章节词
    const headingHit = lines.some((l) => {
      if (sec.kw.some((k) => l.startsWith(k))) return true
      return l.length <= 18 && sec.kw.some((k) => l.includes(k))
    })
    const bodyHit = countOccurrences(resumeText, sec.kw) >= 3
    if (headingHit || bodyHit) hit.push(sec)
    else missing.push(sec)
  }
  const got = hit.reduce((s, x) => s + x.weight, 0)
  const score = Math.round((got / SECTION_WEIGHT_SUM) * 100)
  return {
    key: 'completeness',
    label: '完整度',
    weight: 0.25,
    score,
    detail: `识别到 ${hit.length}/${SECTIONS.length} 个标准章节${hit.length ? `（${hit.map((h) => h.label).join('、')}）` : ''}`,
    evidence: missing.map((m) => `缺少「${m.label}」章节`),
    meta: { hit: hit.map((h) => h.key), missing: missing.map((m) => m.key) },
  }
}

// ---------- 维度二：量化成果 ----------
function scoreQuantification(resumeText) {
  const sentences = splitSentences(resumeText)
  // 经历句：含结果型动词，或含「数字 + 业务量词」。
  // 只认业务量词不认裸数字，避免把「2023.09-2027.06」这类就读时间算成经历句
  const entitySentences = sentences.filter(
    (s) => RESULT_VERBS.some((v) => s.includes(v)) || (s.match(NUMBER_RE) || []).length > 0,
  )
  const quantified = []
  let occurrences = 0
  for (const s of entitySentences) {
    const m = s.match(NUMBER_RE)
    if (m && m.length) {
      quantified.push(s)
      occurrences += m.length
    }
  }
  const denominator = Math.max(1, entitySentences.length)
  const ratio = quantified.length / denominator
  // 双口径：既要看量化条数（绝对量），也要看量化句在经历句里的占比（密度）
  // 密度阈值取 0.6：一半经历句没数字时不该给满分，否则会出现「100 分但证据里还列着未量化句子」的自相矛盾
  const score = clamp(Math.round(60 * Math.min(1, occurrences / 5) + 40 * Math.min(1, ratio / 0.6)), 0, 100)
  const evidence = []
  if (quantified.length) {
    evidence.push(`已量化 ${quantified.length} 句，例：${quantified[0].slice(0, 40)}`)
  }
  const plain = entitySentences.filter((s) => !quantified.includes(s))
  if (plain.length) {
    evidence.push(`未量化 ${plain.length} 句，例：${plain[0].slice(0, 40)}`)
  }
  return {
    key: 'quantification',
    label: '量化成果',
    weight: 0.3,
    score,
    detail: `经历类语句 ${entitySentences.length} 句，其中带数字 ${quantified.length} 句（${Math.round(ratio * 100)}%），数字共 ${occurrences} 处`,
    evidence,
    meta: { entityCount: entitySentences.length, quantifiedCount: quantified.length, occurrences },
  }
}

// ---------- 维度三：岗位覆盖 ----------
// 把 JD 的每条要求 / 岗位技能词当作锚点，在简历里做字面比对。
// 一条要求需要至少一半锚点命中才算覆盖，避免「只写了 Vue 就被判满足整条前后端要求」。
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, '')

function buildRequirements(jd, positionSkills) {
  const list = []
  if (jd && (jd.must || []).length) {
    const core = [...(jd.must || []), ...(jd.nice || [])]
    for (const m of jd.must) list.push({ text: m, weight: 1.2, source: 'jd-must' })
    for (const n of jd.nice || []) list.push({ text: n, weight: 0.6, source: 'jd-nice' })
    // 关键词若已被某条硬性要求/加分项包含，就不再单独计一遍，避免同一条要求被扣两次分
    for (const k of jd.keywords || []) {
      if (core.some((c) => norm(c).includes(norm(k)))) continue
      list.push({ text: k, weight: 0.8, source: 'jd-keyword' })
    }
  } else if (positionSkills && positionSkills.length) {
    for (const s of positionSkills) list.push({ text: s, weight: 1, source: 'position' })
  } else {
    for (const s of ['沟通', '团队协作', '项目', '实习', '技能']) {
      list.push({ text: s, weight: 1, source: 'generic' })
    }
  }
  return list
}

function anchorsOf(text) {
  const raw = String(text || '')
  const lower = raw.toLowerCase()
  const terms = TECH_TERMS.filter((t) => lower.includes(String(t).toLowerCase()))
  // 英文/缩写词（Docker、TypeScript、CI/CD、API）单独抽出，覆盖词典里没收录的栈
  const english = (raw.match(/[A-Za-z][A-Za-z0-9+#/.-]{1,}/g) || [])
    .map((s) => s.toLowerCase())
    .filter((s) => !['and', 'or', 'the', 'with', 'for', 'you', 'will'].includes(s))
  const all = [...new Set([...terms.map((t) => String(t).toLowerCase()), ...english])]
  if (all.length) return all
  // 没有技能词的要求（例如「有较强的沟通能力」）按顿号/逗号拆成短语再比对
  return raw
    .split(/[、，,／/与和及\u3000\s]+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .slice(0, 6)
}

function scoreCoverage(resumeText, jd, positionSkills) {
  const reqs = buildRequirements(jd, positionSkills)
  const resumeLower = norm(resumeText)
  let weightedHit = 0
  let weightSum = 0
  const uncovered = []
  const covered = []
  for (const req of reqs) {
    const anchors = anchorsOf(req.text)
    // 抽不出锚点的要求无法判断，不计入分母，避免「分析不了就扣分」
    if (!anchors.length) continue
    weightSum += req.weight
    const hitAnchors = anchors.filter((a) => resumeLower.includes(norm(a)))
    const ratio = hitAnchors.length / anchors.length
    weightedHit += req.weight * ratio
    if (ratio >= 0.5) covered.push({ text: req.text, ratio })
    else uncovered.push({ text: req.text, ratio, missing: anchors.filter((a) => !resumeLower.includes(norm(a))).slice(0, 3) })
  }
  const coverage = weightSum ? weightedHit / weightSum : 0
  const score = clamp(Math.round(coverage * 100), 0, 100)
  const source = reqs[0] ? reqs[0].source : 'generic'
  const sourceLabel = source.startsWith('jd') ? 'JD 要求' : source === 'position' ? '岗位技能词' : '通用能力词'
  const evidence = uncovered.slice(0, 6).map((u) => `${sourceLabel}「${u.text}」未在简历中体现${u.missing.length ? `（缺 ${u.missing.join('、')}）` : ''}`)
  return {
    key: 'coverage',
    label: '岗位覆盖',
    weight: 0.3,
    score,
    detail: `${sourceLabel}共 ${reqs.length} 条，完全或部分覆盖 ${covered.length} 条，加权覆盖率 ${Math.round(coverage * 100)}%`,
    evidence,
    meta: { source, total: reqs.length, covered: covered.length, uncovered: uncovered.map((u) => u.text).slice(0, 8) },
  }
}

// ---------- 维度四：表达清晰度 ----------
function scoreClarity(resumeText) {
  const sentences = splitSentences(resumeText)
  const chars = resumeText.replace(/\s/g, '').length
  const avgLen = sentences.length ? Math.round(sentences.reduce((s, x) => s + x.length, 0) / sentences.length) : 0

  const lines = resumeText.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length >= 8)
  const bulletLines = lines.filter((l) => /^[-•·*\u2022]|^\d+[.、)）]|^[一二三四五六七八九十]+[、.]/.test(l))
  const bulletRatio = lines.length ? bulletLines.length / lines.length : 0

  const clicheCount = countOccurrences(resumeText, CLICHES)

  let score = 100
  const evidence = []
  if (avgLen < 10) { score -= 12; evidence.push(`句子偏碎，平均句长 ${avgLen} 字`) }
  else if (avgLen < 12) { score -= 6; evidence.push(`句子略短，平均句长 ${avgLen} 字`) }
  else if (avgLen <= 40) { /* 适中，不扣分 */ }
  else if (avgLen <= 55) { score -= 8; evidence.push(`长句偏多，平均句长 ${avgLen} 字`) }
  else { score -= 15; evidence.push(`长句过多，平均句长 ${avgLen} 字`) }

  if (bulletRatio >= 0.4) { /* 条目化良好 */ }
  else if (bulletRatio >= 0.25) { score -= 6; evidence.push(`条目化不足，仅 ${Math.round(bulletRatio * 100)}% 的行是条目`) }
  else if (bulletRatio >= 0.1) { score -= 12; evidence.push(`条目化不足，仅 ${Math.round(bulletRatio * 100)}% 的行是条目`) }
  else { score -= 18; evidence.push('几乎不分条，整段叙述') }

  if (clicheCount >= 5) { score -= 16; evidence.push(`空话表述 ${clicheCount} 处（${CLICHES.filter((c) => resumeText.includes(c)).slice(0, 3).join('、')}）`) }
  else if (clicheCount >= 2) { score -= 8; evidence.push(`空话表述 ${clicheCount} 处（${CLICHES.filter((c) => resumeText.includes(c)).slice(0, 3).join('、')}）`) }

  if (chars < 250) { score -= 18; evidence.push(`全文仅 ${chars} 字，信息量不足`) }
  else if (chars < 400) { score -= 10; evidence.push(`全文 ${chars} 字，偏短`) }
  else if (chars > 2500) { score -= 6; evidence.push(`全文 ${chars} 字，偏长可能导致重点分散`) }

  return {
    key: 'clarity',
    label: '表达清晰度',
    weight: 0.15,
    score: clamp(score, 0, 100),
    detail: `平均句长 ${avgLen} 字，条目化 ${Math.round(bulletRatio * 100)}%，空话 ${clicheCount} 处，全文 ${chars} 字`,
    evidence,
    meta: { avgLen, bulletRatio: Math.round(bulletRatio * 100), clicheCount, chars },
  }
}

// ---------- 建议生成（规则模板，模型不可用时使用） ----------
function buildSuggestions(dimensions) {
  const byKey = Object.fromEntries(dimensions.map((d) => [d.key, d]))
  const list = []

  const cov = byKey.coverage
  if (cov && cov.score < 80) {
    list.push({
      key: 'coverage',
      title: '补上岗位要求里没体现的能力',
      text: cov.evidence.length
        ? `${cov.evidence[0]}。优先补 1–2 条真实经历，写清做了什么、怎么做的、结果如何；确实没有的不要编。`
        : '把 JD 里出现的技能词逐个对照简历，缺哪个补哪个。',
    })
  }

  const quant = byKey.quantification
  if (quant && quant.score < 80) {
    list.push({
      key: 'quantification',
      title: '给经历补上数字',
      text: `你的经历类语句里有 ${quant.meta.entityCount - quant.meta.quantifiedCount} 句没有数字。把「负责门店销售」改成「负责门店销售，月均成交 30 单，环比提升 18%」这类写法，数字要真实可查。`,
    })
  }

  const comp = byKey.completeness
  if (comp && comp.score < 80) {
    list.push({
      key: 'completeness',
      title: '补齐简历骨架',
      text: comp.evidence.length
        ? `${comp.evidence.join('；')}。学生简历至少要有教育、实习/项目、技能三块，缺一块 HR 就没法判断你会什么。`
        : '按教育、实习、项目、技能四块自查一遍。',
    })
  }

  const clar = byKey.clarity
  if (clar && clar.score < 80) {
    list.push({
      key: 'clarity',
      title: '把话写短、写具体',
      text: clar.evidence.length
        ? `${clar.evidence.join('；')}。每条经历压到一句话，动词开头，删掉「认真负责」这类无法验证的词。`
        : '每条经历压到一句话，动词开头。',
    })
  }
  return list.slice(0, 3)
}

function fallbackSummary(d) {
  const weakest = [...d.dimensions].sort((a, b) => a.score - b.score)[0]
  const bandText = { 优秀: '整体已经达到可投水平', 良好: '基础不错，补两处就能投', 中等: '能看出经历，但表达和量化不够', 待提升: '信息量偏少，需要重写' }
  // 总评只说判断，不重复下方建议的具体改法（建议已在 advice 里逐条列出）
  return `${bandText[d.band]}。四维得分 ${d.dimensions.map((x) => `${x.label} ${x.score}`).join('、')}，其中「${weakest.label}」失分最多（${weakest.score} 分）。`
}

function buildSummaryPrompt(d) {
  const lines = d.dimensions.map((x) => `${x.label}：${x.score}/100（${x.detail}）`)
  const ev = d.dimensions.flatMap((x) => x.evidence.map((e) => `- [${x.label}] ${e}`)).slice(0, 10)
  return [
    {
      role: 'system',
      content: [
        '你是校招简历诊断顾问，面向没有工作经验的应届生。',
        '只根据给定分数和证据点评，不要编造简历里不存在的内容，不要重新打分，不要给空洞的鼓励。',
        '语言克制、具体、可执行，避免「建议进一步优化」这类无信息量的句子。',
      ].join(''),
    },
    {
      role: 'user',
      content: [
        '四维诊断结果：',
        ...lines,
        '',
        '证据：',
        ...ev,
        '',
        '请输出一个 JSON 对象，不要输出其他文字或代码块标记：',
        '{"summary":"80 字以内的总评","advice":["建议1","建议2","建议3"]}',
        '要求：summary 点出最该改的一处；advice 三条，每条 30 字以内、以动词开头、必须对应上面的证据。',
      ].join('\n'),
    },
  ]
}

/**
 * 主入口：对一份简历做四维诊断
 * @param {{resumeText:string, jd?:object|null, position?:string, positionSkills?:string[]}} input
 * @returns {object}
 */
function diagnoseResume({ resumeText, jd = null, position = '', positionSkills = [] }) {
  const text = String(resumeText || '').replace(/\r/g, '')
  const dimensions = [
    scoreCompleteness(text),
    scoreQuantification(text),
    scoreCoverage(text, jd, positionSkills),
    scoreClarity(text),
  ]
  const total = Math.round(dimensions.reduce((s, d) => s + d.score * d.weight, 0))
  const band = total >= 80 ? '优秀' : total >= 65 ? '良好' : total >= 50 ? '中等' : '待提升'
  const suggestions = buildSuggestions(dimensions)
  const result = { version: 'diag-v1', position: String(position || ''), total, band, dimensions, suggestions }
  result.summary = fallbackSummary(result)
  return result
}

module.exports = { diagnoseResume, buildSummaryPrompt, fallbackSummary, SECTIONS, CLICHES }
