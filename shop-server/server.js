// 优先加载本地 .env 环境变量（含 API Key，不提交 Git）；生产环境可用系统环境变量覆盖
require('dotenv').config()

const express = require('express')
const cors = require('cors')

const { initDatabase, exportDb, getDb } = require('./db')
const config = require('./config')
const authService = require('./authService')
const { authRequired } = require('./authMiddleware')
const sessionService = require('./sessionService')
const profileService = require('./profileService')

const { parseResume } = require('./resumeParser.js')
const { buildQuestionBank } = require('./interviewData.js')
const { generateQuestions } = require('./questionGenerator.js')
const { parseJd } = require('./jdParser.js')
const { matchJd } = require('./jobMatcher.js')
const { embed } = require('./embedding.js')
const { InMemoryVectorStore } = require('./vectorStore.js')
const { upload, extractPdfText } = require('./pdfResumeParser')
const { diagnoseResume, buildSummaryPrompt } = require('./resumeDiagnosis')
const llmClient = require('./llmClient')
const embeddingClient = require('./embeddingClient')
const semanticMatch = require('./semanticMatch')
const toolRegistry = require('./toolRegistry')
const { computeSpeechMetrics, summarizeSpeech } = require('./speechMetrics')
const asrClient = require('./asrClient')
const multer = require('multer')

const app = express()

// CORS：开发环境放开；生产环境按 CORS_ORIGIN 白名单（逗号分隔），未配置则不允许跨域
// CORS_ORIGIN=* 表示放开所有来源（演示期用，上线后应换成具体前端域名）
const rawCorsOrigin = (process.env.CORS_ORIGIN || '').trim()
const corsOrigin = config.isProd
  ? rawCorsOrigin
    ? rawCorsOrigin === '*'
      ? '*'
      : rawCorsOrigin.split(',').map((s) => s.trim())
    : false
  : true
app.use(cors({ origin: corsOrigin }))
app.use(express.json())

// 轻量内存限流：按 IP 计数，窗口内超阈值返回 429（不引外部依赖，适合当前规模）
const rateHits = new Map()
function rateLimit({ windowMs, max, message }) {
  return (req, res, next) => {
    const now = Date.now()
    const ip = req.ip || (req.socket && req.socket.remoteAddress) || 'unknown'
    const entry = rateHits.get(ip)
    if (!entry || now > entry.resetAt) {
      rateHits.set(ip, { count: 1, resetAt: now + windowMs })
      return next()
    }
    entry.count += 1
    if (entry.count > max) {
      return res.status(429).json({ message })
    }
    next()
  }
}
// 登录/注册/微信静默登录：1 分钟内最多 10 次，缓解暴力破解与刷注册
const authLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: '操作过于频繁，请稍后再试',
})

// ======================================================================
// 并发闸门（免费档适配件）
// 免费容器只有 0.25 vCPU / 512MB，两个大模型请求同时进来就会 OOM 崩进程。
// 这里只拦「重请求」（出题 / 对话 / 报告），超出的立刻返回 429 提示，
// 把「崩溃 503」换成「稍后再试」，前端能正常弹提示而不是白屏。
// ======================================================================
const HEAVY_PATHS = ['/api/interview/start', '/api/chat', '/api/chat/stream', '/api/report', '/api/match-jobs', '/api/resume/parse-pdf', '/api/resume/diagnose']
const MAX_HEAVY_ACTIVE = 2
let heavyActive = 0

app.use((req, res, next) => {
  if (req.method !== 'POST') return next()
  const isHeavy = HEAVY_PATHS.some((p) => req.path === p || req.path.startsWith(p))
  if (!isHeavy) return next()
  if (heavyActive >= MAX_HEAVY_ACTIVE) {
    return res.status(429).json({ message: '当前使用人数较多，请稍等十几秒再试' })
  }
  heavyActive += 1
  let released = false
  const release = () => {
    if (released) return
    released = true
    heavyActive = Math.max(0, heavyActive - 1)
  }
  res.on('finish', release)
  res.on('close', release)
  next()
})

// ======================================================================
// SSE 连接最长存活时间：防止页面挂起后连接一直占着实例
// ======================================================================
const SSE_MAX_MS = 5 * 60 * 1000

// ======================================================================
// RAG 架构说明（检索 → 生成）
// 检索（Retrieval）：题库向量化 → 内存向量库余弦 Top-K 检索
// 对话推进：题目选取、流程状态、四维评分由规则引擎 + 检索控制；外部模型仅生成追问 / 点评 / 建议文案，
//           调用失败自动回退规则模板，流程不中断。
// 账户与会话：JWT 鉴权，简历 / 场次 / 问答 / 报告落 SQLite
// ======================================================================

const TYPE_QUOTA = 2
// 薄弱维度 → 对应题型：长期画像里反复偏弱的维度，下次选题给相关题型加权
const DIMENSION_TO_TYPES = {
  专业度: ['技术'],
  项目深度: ['项目'],
  抗压能力: ['行为'],
  逻辑表达: ['行为'],
}
const WEAK_TYPE_BOOST = 0.05
const END_TEXT = '感谢你的回答，今天的面试到此结束，请查看评估报告。'

const DEFAULT_PROFILE = {
  position: '目标岗位',
  keywords: ['沟通表达', '学习能力', '执行落地'],
  highlights: [],
  summary: '未提供有效简历，已降级使用通用题库。',
}

const createSessionId = () =>
  `s-${Date.now()}-${Math.round(Math.random() * 100000)}`

const hitAny = (text, keywords = []) => keywords.some((k) => text.includes(k))

// 最低回答字数：短于该值视为未展开，先走追问引导，不直接判答完
const MIN_ANSWER_LEN = 12

// 实质回答判定：字数达标 且 命中实质关键词（mustKeywords）；未配实质词时回退宽松关键词。
// 关键词命中字面优先，字面未命中再用向量相似度兜底；向量不可用时退回纯字面。
const isSubstantive = async (text, question) => {
  if (text.length < MIN_ANSWER_LEN) return false
  const must = question.mustKeywords && question.mustKeywords.length
    ? question.mustKeywords
    : question.keywords
  // 生成式题目只有题干、没有关键词：按回答长度判定，
  // 否则永远命不中关键词，会在一道题上无限追问
  if (!must || !must.length) {
    return String(text).replace(/\s/g, '').length >= 40
  }
  return semanticMatch.semanticHitAny(text, must)
}

// RAG 检索：简历向量 vs 题库向量，返回配额选题 + 全量命中明细
// 优先调用真语义 embedding；未配置 / 余额不足 / 超时 / 报错时自动回退本地哈希向量。
const questionText = (q) =>
  `${q.question} ${(q.keywords || []).join(' ')} ${q.type} ${q.stage}`

const retrieveTopK = async (resume, profile, bank, weakDimensions = {}) => {
  const weakDimNames = Object.keys(weakDimensions || {})
  const weakTypes = new Set()
  weakDimNames.forEach((d) => (DIMENSION_TO_TYPES[d] || []).forEach((t) => weakTypes.add(t)))
  // 检索文本叠加历史薄弱维度，让相关题目更容易被召回
  const queryText = `${resume} ${profile.position} ${(profile.keywords || []).join(' ')} ${weakDimNames.join(' ')}`

  const api = await embeddingClient.embedBatch(bank.map(questionText).concat(queryText))
  let bankVectors
  let queryVector
  if (api) {
    bankVectors = api.vectors.slice(0, bank.length)
    queryVector = api.vectors[bank.length]
  } else {
    bankVectors = bank.map((q) => embed(questionText(q)))
    queryVector = embed(queryText)
  }

  const store = new InMemoryVectorStore()
  bank.forEach((question, i) => store.add(question, bankVectors[i]))
  const hits = store
    .search(queryVector, bank.length)
    .map((hit) =>
      weakTypes.has(hit.item.type)
        ? { ...hit, score: Number((hit.score + WEAK_TYPE_BOOST).toFixed(4)) }
        : hit,
    )

  const byType = {}
  hits.forEach((hit) => {
    const type = hit.item.type
    if (!byType[type]) byType[type] = []
    byType[type].push(hit)
  })
  const selected = Object.values(byType)
    .flatMap((list) => list.slice(0, TYPE_QUOTA))
    .map((hit) => ({ ...hit.item, score: hit.score }))
    .sort((a, b) => (a.stageRank ?? 2) - (b.stageRank ?? 2) || a.id - b.id)

  return { selected, hits }
}

// ======================================================================
// 认证接口（公开）
// ======================================================================
app.post('/api/auth/register', authLimiter, (req, res) => {
  try {
    const { username, password, nickname } = req.body || {}
    const result = authService.register(username, password, nickname)
    res.json({ message: '注册成功', ...result })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

app.post('/api/auth/login', authLimiter, (req, res) => {
  try {
    const { username, password } = req.body || {}
    const result = authService.login(username, password)
    res.json({ message: '登录成功', ...result })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

// 小程序静默登录：前端 wx.login 拿 code 换 openid，查/建用户后签发自有 JWT
app.post('/api/auth/wechat-login', authLimiter, async (req, res) => {
  try {
    const { code, nickname, avatar } = req.body || {}
    if (!code) throw new Error('缺少微信登录 code')
    const result = await authService.loginByWechat(code, nickname, avatar)
    res.json({ message: '登录成功', ...result })
  } catch (e) {
    res.status(400).json({ message: e.message })
  }
})

app.get('/api/auth/profile', authRequired, (req, res) => {
  res.json({ user: authService.getUserProfile(req.user.id) })
})

// 探活接口（公开）：给部署平台/监控/本地脚本一个不依赖登录的 200。
// 只报「活着 + 版本 + 依赖是否就绪」，不暴露任何配置与数据。
app.get('/api/health', (req, res) => {
  const llm = llmClient.status()
  res.json({
    ok: true,
    service: 'ai-interview-coach',
    time: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    llmReady: !!llm.configured,
    embeddingReady: !!embeddingClient.status().configured,
  })
})

// 运维备份（密钥鉴权，不走登录）：把线上库整份拉走。
// 免费容器一重建文件系统就重置，数据只有拉到本地才算真正留住。
app.get('/api/admin/export', (req, res) => {
  const key = req.get('x-admin-key') || req.query.key || ''
  if (!config.adminExportKey || key !== config.adminExportKey) {
    return res.status(403).json({ message: '无权访问' })
  }
  try {
    const buf = exportDb()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
    res.setHeader('Content-Type', 'application/octet-stream')
    res.setHeader('Content-Disposition', `attachment; filename="interview-${stamp}.db"`)
    res.setHeader('X-Db-Bytes', String(buf.length))
    res.send(buf)
  } catch (e) {
    res.status(500).json({ message: '导出失败：' + e.message })
  }
})

// 导出摘要（JSON）：写测试报告时直接可用，不必再解库
app.get('/api/admin/export.json', (req, res) => {
  const key = req.get('x-admin-key') || req.query.key || ''
  if (!config.adminExportKey || key !== config.adminExportKey) {
    return res.status(403).json({ message: '无权访问' })
  }
  try {
    const db = getDb()
    const users = db.prepare('SELECT id, username, nickname, created_at FROM users ORDER BY id').all()
    const sessions = db
      .prepare(
        `SELECT session_id, user_id, position, finished, scores_json, degraded, created_at, finished_at
         FROM interview_sessions ORDER BY id`
      )
      .all()
    const msgRows = db.prepare('SELECT session_id, COUNT(*) AS n FROM interview_messages GROUP BY session_id').all()
    const msgMap = {}
    msgRows.forEach((r) => (msgMap[r.session_id] = r.n))

    const list = sessions.map((s) => {
      let scores = null
      try {
        scores = s.scores_json ? JSON.parse(s.scores_json) : null
      } catch (e) {
        scores = null
      }
      return {
        sessionId: s.session_id,
        userId: s.user_id,
        position: s.position,
        finished: !!s.finished,
        degraded: !!s.degraded,
        scores,
        messages: msgMap[s.session_id] || 0,
        createdAt: s.created_at,
        finishedAt: s.finished_at,
      }
    })

    res.json({
      exportedAt: new Date().toISOString(),
      service: 'ai-interview-coach',
      stats: {
        users: users.length,
        sessions: sessions.length,
        finishedSessions: list.filter((x) => x.finished).length,
        messages: Object.values(msgMap).reduce((a, b) => a + b, 0),
      },
      users,
      sessions: list,
    })
  } catch (e) {
    res.status(500).json({ message: '导出失败：' + e.message })
  }
})

// Lv2 骨架自检：核对大模型配置是否就位（不返回 Key 明文）；未配置时前端/联调可据此走规则兜底
app.get('/api/llm/status', authRequired, (req, res) => {
  res.json({ ...llmClient.status(), embedding: embeddingClient.status(), recentErrors: llmClient.getRecentErrors() })
})

// ======================================================================
// 任务 1：简历解析 + RAG 选题，创建会话（需登录）
// ======================================================================
app.post('/api/interview/start', authRequired, async (req, res) => {
  const userId = req.user.id
  const { position, resume, jd: rawJd, mode: rawMode, persona: rawPersona } = req.body || {}
  const persona = rawPersona === 'hr' ? 'hr' : 'tech'
  // 真实模式：每题限时；训练模式：不限时（与旧行为一致）。默认训练，避免老客户端被动变异步
  const mode = rawMode === 'real' ? 'real' : 'training'
  const timing = { ...(mode === 'real' ? config.timing.real : config.timing.training) }
  const sid = createSessionId()
  const resumeText = typeof resume === 'string' ? resume.trim() : ''
  const jdText = typeof rawJd === 'string' ? rawJd.trim() : ''

  let profile = DEFAULT_PROFILE
  let bank = []
  let retrieved = []
  let degraded = false
  let genSource = 'bank'

  // 读取长期画像：历史反复偏弱的维度用于本次选题侧重；读取失败回退空画像
  let memory = { weakDimensions: {} }
  try {
    memory = profileService.getProfile(userId)
  } catch (e) {
    console.warn('[Memory] 读取长期画像失败，按无历史处理：', e.message)
  }

  // JD 结构化：开考时抽取一次，后续出题、追问、报告全程复用。
  // 解析失败（未配置模型 / 超时 / 有效要求不足）时 jd 为 null，整场按无 JD 走，不阻断。
  let jd = null
  if (jdText) {
    try {
      jd = await parseJd(jdText)
    } catch (e) {
      console.warn('[JD] 解析异常，按无 JD 处理：', (e && e.message) || e)
    }
  }
  const positionText = String(position || (jd && jd.role) || '目标岗位').trim()

  try {
    if (!resumeText) {
      degraded = true
      profile = { ...DEFAULT_PROFILE, position: positionText, persona }
      if (jd) profile.jd = jd
      bank = buildQuestionBank(profile)
    } else {
      profile = parseResume(positionText, resumeText)
      profile.persona = persona
      // 把 JD 挂到画像上：出题、追问、点评都从 profile.jd 取，避免各处重复传参
      if (jd) profile.jd = jd

      // B 阶段：优先按简历生成 8–12 道题（带三档追问方向）；
      // 生成失败（未配置 Key / 超时 / 解析失败 / 有效题量不足）回退原有题库检索，主流程不中断
      let generated = null
      try {
        generated = await generateQuestions({ profile, resumeText, persona, count: 8, jd })
      } catch (e) {
        console.warn('[GenQ] 生成异常，回退题库检索：', (e && e.message) || e)
      }

      if (generated && generated.length) {
        bank = generated
        retrieved = generated.map((q) => ({
          id: q.id,
          type: q.type,
          score: null,
          question: q.question,
          // 阶段五：标出「缺口题」与其对应的 JD 要求，前端预览能看出出题意图
          gap: q.gap === true,
          jdRef: q.jdRef || '',
        }))
        genSource = 'llm'
      } else {
        const allQuestions = buildQuestionBank(profile)
        const { selected } = await retrieveTopK(resumeText, profile, allQuestions, memory.weakDimensions)
        if (!selected.length) {
          degraded = true
          bank = buildQuestionBank(DEFAULT_PROFILE)
        } else {
          bank = selected
          retrieved = selected.map((q) => ({
            id: q.id,
            type: q.type,
            score: q.score,
            question: q.question,
          }))
        }
      }
    }
  } catch (error) {
    console.warn('[RAG] 检索失败，降级使用默认题库：', error.message)
    degraded = true
    profile = DEFAULT_PROFILE
    bank = buildQuestionBank(DEFAULT_PROFILE)
    retrieved = []
  }

  const resumeId = sessionService.saveResume({
    userId,
    position: profile.position,
    rawText: resumeText,
    profile,
  })

  const state = {
    profile,
    persona,
    mode,
    timing,
    jd,
    index: -1,
    answers: [],
    followed: {},
    probed: {},
    followDepth: {},
    answeredSet: {},
    finished: false,
  }
  sessionService.createSession({
    userId,
    resumeId,
    position: profile.position,
    sid,
    bank,
    retrieved,
    degraded,
    state,
  })

  const countByType = bank.reduce((acc, q) => {
    acc[q.type] = (acc[q.type] || 0) + 1
    return acc
  }, {})

  res.json({
    sessionId: sid,
    profile,
    persona,
    mode,
    timing,
    jd,
    genSource,
    bankMeta: countByType,
    total: bank.length,
    degraded,
    retrieved,
    preview: bank.slice(0, 3).map((q) => ({
      type: q.type,
      question: q.question,
      gap: q.gap === true,
      jdRef: q.jdRef || '',
    })),
  })
})

// 语音作答的表达指标：客户端只上报原始数据（录音时长、停顿次数与累计停顿），
// 字数与填充词由服务端从同一条回答文本重新统计，前端传不进分数。
// 文字作答或数据不足时返回 null，不占位、不影响其他维度。
const recordSpeechMetric = (state, text, raw) => {
  if (!raw || typeof raw !== 'object') return null
  const metric = computeSpeechMetrics({
    text,
    durationSec: Number(raw.durationSec) || 0,
    pauses: raw.pauses,
    pauseSec: raw.pauseSec,
  })
  if (!metric.valid) return null
  if (!Array.isArray(state.speechMetrics)) state.speechMetrics = []
  state.speechMetrics.push(metric)
  return metric
}

// ======================================================================
// 三档追问（B 阶段）
// 题库题沿用 1 层追问；生成式题最多 3 层：具体例子 → 量化结果 → 反思权衡。
// 判定只看回答文本本身，不额外调用模型，避免每轮多一次请求。
// ======================================================================
const PROBE_TEXT = [
  '能再具体一点吗？请结合你亲身经历的一个例子，说说当时的做法和最终结果。',
  '这件事有没有可量化的结果？比如处理了多少数据、耗时缩短了多少、指标前后变化是多少。',
  '如果重做一次，你会在哪个环节改进？为什么？',
]

// 模型生成追问时偶尔会把原题复述一遍：判定为「复述」就丢弃，退回规则文案。
// 只做保守判断，避免误杀正常的追问（追问一般都会带出回答里的新信息）。
const looksRepeated = (reply, question) => {
  const norm = (s) => String(s || '').replace(/[\s，。？！、；：,.?!;:"'“”‘’（）()【】\[\]「」]/g, '')
  const r = norm(reply)
  const q = norm(question)
  if (!r || !q) return false
  if (r === q) return true
  // 回复把整道题包了进去
  if (r.length > q.length && r.includes(q)) return true
  // 开头 12 个字与题目一致、且长度相近
  if (r.slice(0, 12) === q.slice(0, 12) && Math.abs(r.length - q.length) <= 8) return true
  return false
}

const pickProbeDepth = (text, depth, maxDepth) => {
  if (depth >= maxDepth) return 0
  const len = String(text || '').replace(/\s/g, '').length
  const hasNumber = /\d/.test(text || '')
  // 回答过短：继续要细节
  if (len < 60) return depth + 1
  // 第一层：回答有一定长度但没有任何数字，要求量化
  if (depth === 0 && !hasNumber && len < 200) return depth + 1
  // 第二层：仍然没有数字，继续要求量化结果
  if (depth === 1 && !hasNumber) return depth + 1
  return 0
}

// ======================================================================
// 任务 2：多轮模拟面试（需登录）
// ======================================================================
app.post('/api/chat', authRequired, async (req, res) => {
  const userId = req.user.id
  const { sessionId, message, metric } = req.body || {}
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return res.status(400).json({ message: '缺少 sessionId' })
  }
  const session = sessionService.getSession(sessionId.trim(), userId)

  // Lv2 接入说明：
  // 选题、是否推进、评分依据仍由规则引擎 + 检索决定；仅在规则判定为「追问」时，
  // 优先调用 llmClient.generateReply(scene: followUp) 生成更自然的追问话术。
  // 模型未配置 Key / 超时 / 限流 / 报错时一律返回 null，自动回退下方规则模板，面试不中断。
  // 下一题原题始终取自检索题库，不交给模型生成，保证题目接地、可控。

  if (!session) {
    return res.status(404).json({ message: '会话不存在，请先开始面试' })
  }

  const text = typeof message === 'string' ? message.trim() : ''
  if (!text) {
    return res.status(400).json({ message: '回答内容不能为空' })
  }
  const state = session.state
  const current = session.bank[state.index]

  let reply = END_TEXT
  let finished = true
  let type = '收尾'
  let stage = '收尾'
  let isFollowUp = 0
  let usedLlm = false
  let usedTools = []

  if (state.finished) {
    reply = END_TEXT
  } else if (state.index === -1) {
    // 开场：抛出第一题
    state.index = 0
    reply = session.bank[0].question
    finished = false
    type = session.bank[0].type
    stage = session.bank[0].stage
    sessionService.addMessage({
      sid: sessionId,
      userId,
      role: 'ai',
      type,
      stage,
      content: reply,
      isFollowUp: 0,
    })
  } else {
    // 第四阶段 4.2：按题号留一份作答轨迹，供报告做逐题复盘。
    // answeredSet 此刻尚未写入，据此区分「首次作答」与「追问补充」，不额外加字段。
    const wasAnswered = Boolean(state.answeredSet[state.index])
    state.answerLog = Array.isArray(state.answerLog) ? state.answerLog : []
    state.answerLog.push({ i: state.index, t: text, fu: wasAnswered ? 1 : 0 })
    state.answers.push(text)
    state.answeredSet[state.index] = true
    recordSpeechMetric(state, text, metric)
    sessionService.addMessage({
      sid: sessionId,
      userId,
      role: 'user',
      type: current?.type || '',
      stage: current?.stage || '',
      content: text,
      isFollowUp: 0,
    })

    // Lv2：模型追问生成；返回 null（未配置/超时/限流/报错）时回退规则话术
    // 带入本场最近历史问答作为多轮上下文；当前回答已通过 userAnswer 传入，不重复进 history
    const recent = sessionService.listRecentMessages(sessionId, 10)
    const history = recent.filter((m, i) => !(i === recent.length - 1 && m.role === 'user'))
    const llmFollowUp = async () => {
      const base = {
        profile: state.profile,
        scene: 'followUp',
        question: current?.question || '',
        userAnswer: text,
        history,
      }
      // 工具开关关闭时回退纯文本生成；开启时走工具闭环：模型调取画像/候选题素材后再组织追问
      if (!config.llm.toolsEnabled) {
        const plain = await llmClient.generateReply(base)
        return plain ? { content: plain, usedTools: [] } : null
      }
      return llmClient.generateReplyWithTools({
        ...base,
        tools: toolRegistry.TOOL_DEFINITIONS,
        executeTool: toolRegistry.executeTool,
        ctx: { userId, session, state },
      })
    }

    const followUp = (current.followUps || []).find(
      (f) => !state.followed[state.index] && hitAny(text, f.trigger),
    )

    if (followUp) {
      state.followed[state.index] = true
      const llmOut = await llmFollowUp()
      // 模型复述原题时丢弃，退回题库预置追问
      const okContent = Boolean(llmOut && llmOut.content && !looksRepeated(llmOut.content, current?.question))
      reply = okContent ? llmOut.content : followUp.question
      usedLlm = okContent
      if (okContent) usedTools = llmOut.usedTools || []
      finished = false
      type = '追问'
      stage = `${current.type}追问`
      isFollowUp = 1
    } else if (await isSubstantive(text, current)) {
      if (state.index + 1 < session.bank.length) {
        state.index += 1
        const next = session.bank[state.index]
        reply = next.question
        finished = false
        type = next.type
        stage = next.stage
      } else {
        state.finished = true
        reply = END_TEXT
      }
    } else {
      if (!state.probed[state.index]) {
        state.probed[state.index] = true
        const llmOut = await llmFollowUp()
        const okContent = Boolean(llmOut && llmOut.content && !looksRepeated(llmOut.content, current?.question))
        reply = okContent ? llmOut.content : PROBE_TEXT[0]
        usedLlm = okContent
        if (okContent) usedTools = llmOut.usedTools || []
        finished = false
        type = '追问'
        stage = `${current.type}追问`
        isFollowUp = 1
      } else if (state.index + 1 < session.bank.length) {
        state.index += 1
        const next = session.bank[state.index]
        reply = next.question
        finished = false
        type = next.type
        stage = next.stage
      } else {
        state.finished = true
        reply = END_TEXT
      }
    }

    if (reply !== END_TEXT) {
      sessionService.addMessage({
        sid: sessionId,
        userId,
        role: 'ai',
        type,
        stage,
        content: reply,
        isFollowUp,
      })
    }
  }

  state.finished = finished
  sessionService.saveSessionState(sessionId, state)

  res.json({
    sessionId,
    reply,
    type,
    stage,
    index: state.index,
    total: session.bank.length,
    answered: Object.keys(state.answeredSet || {}).length,
    finished,
    llmUsed: usedLlm,
    llmTools: usedTools.map((t) => t.name),
  })
})

// ======================================================================
// 流式对话：与非流式 /api/chat 共用同一套规则决策
// 选题推进、追问判定、评分依据仍归规则引擎；模型只负责把已经确定的话术说得更自然。
// 事件序列：meta（本轮类型与进度）→ delta（文本片段，可多次）→ done（收尾与统计）
// 模型不可用时 delta 一次性送出规则文案，前端表现与普通接口一致。
// ======================================================================
app.post('/api/chat/stream', authRequired, async (req, res) => {
  const userId = req.user.id
  const { sessionId, message, metric } = req.body || {}

  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return res.status(400).json({ message: '缺少 sessionId' })
  }
  const sid = sessionId.trim()
  const session = sessionService.getSession(sid, userId)
  if (!session) {
    return res.status(404).json({ message: '会话不存在，请先开始面试' })
  }
  const text = typeof message === 'string' ? message.trim() : ''
  if (!text) {
    return res.status(400).json({ message: '回答内容不能为空' })
  }

  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  if (typeof res.flushHeaders === 'function') res.flushHeaders()

  // 客户端可能中途离开（切页、断网），写失败不能影响后续把会话落库
  let closed = false
  res.on('close', () => { closed = true })
  const send = (event, data) => {
    if (closed) return
    try {
      res.write(`event: ${event}\n`)
      res.write(`data: ${JSON.stringify(data)}\n\n`)
    } catch (e) {
      closed = true
    }
  }

  // 硬超时：一条流最多存活 5 分钟，防止页面挂起后永久占用实例
  const hardTimer = setTimeout(() => {
    if (closed || res.writableEnded) return
    send('done', { timeout: true, finished: false, reply: '', sessionId: sid })
    closed = true
    try { res.end() } catch (e) { /* 已断开 */ }
  }, SSE_MAX_MS)
  res.on('close', () => clearTimeout(hardTimer))

  const state = session.state
  const current = session.bank[state.index]

  let reply = END_TEXT
  let ruleReply = ''
  let finished = true
  let type = '收尾'
  let stage = '收尾'
  let isFollowUp = 0
  let usedLlm = false
  // open 开场 / next 下一题 / follow 触发点追问 / probe 回答过短引导 / end 收尾
  let action = 'end'

  const plan = (current && current.followPlan) || []

  if (state.finished) {
    action = 'end'
    ruleReply = END_TEXT
  } else if (state.index === -1) {
    // 开场：抛出第一题，题目原样取自题库，不交给模型生成
    state.index = 0
    action = 'open'
    finished = false
    type = session.bank[0].type
    stage = session.bank[0].stage
    ruleReply = session.bank[0].question
  } else {
    const wasAnswered = Boolean(state.answeredSet[state.index])
    state.answerLog = Array.isArray(state.answerLog) ? state.answerLog : []
    state.answerLog.push({ i: state.index, t: text, fu: wasAnswered ? 1 : 0 })
    state.answers.push(text)
    state.answeredSet[state.index] = true
    // 按题记录每次回答的字数：评分时用它判断「被追问后是越答越有货还是越答越短」
    state.answerLens = state.answerLens || {}
    state.answerLens[state.index] = state.answerLens[state.index] || []
    state.answerLens[state.index].push(String(text || '').replace(/\s/g, '').length)
    recordSpeechMetric(state, text, metric)
    sessionService.addMessage({
      sid,
      userId,
      role: 'user',
      type: current?.type || '',
      stage: current?.stage || '',
      content: text,
      isFollowUp: 0,
    })

    const depth = state.followDepth[state.index] || 0
    // 追问节奏按面试进程走：开场深挖、中段常规、收尾收敛。
    // 真面试也是这个节奏——前半段面试官盯简历细节追问，后半段更多在确认整体判断，
    // 一直深挖会让后段变成审讯。生成题最多 2 层，再深一场会拖到二三十轮。
    const total = session.bank.length || 1
    const pos = total > 1 ? state.index / (total - 1) : 0
    const phase = pos < 0.34 ? 'deep' : pos < 0.67 ? 'mid' : 'light'
    // deep：最多 2 层；mid：1 层；light：默认不追，只补一次极短回答的基本追问
    let maxDepth = phase === 'deep' ? (current.generated ? 2 : 1) : phase === 'mid' ? 1 : 0
    // 例外：回答极短（不到 20 字）说明还没答到点上，后段也补一次基本追问
    const shortAnswer = String(text || '').replace(/\s/g, '').length < 20
    if (phase === 'light' && shortAnswer) maxDepth = 1

    const followUp = depth === 0
      ? (current.followUps || []).find(
          (f) => !state.followed[state.index] && hitAny(text, f.trigger),
        )
      : null
    const nextDepth = pickProbeDepth(text, depth, maxDepth)

    if (followUp) {
      state.followed[state.index] = true
      state.followDepth[state.index] = 1
      action = 'follow'
      finished = false
      type = '追问'
      stage = `${current.type}追问`
      isFollowUp = 1
      ruleReply = followUp.question
    } else if (nextDepth) {
      state.followDepth[state.index] = nextDepth
      action = 'probe'
      finished = false
      type = '追问'
      stage = `${current.type}追问`
      isFollowUp = 1
      ruleReply = PROBE_TEXT[Math.min(nextDepth - 1, PROBE_TEXT.length - 1)]
    } else if (await isSubstantive(text, current)) {
      if (state.index + 1 < session.bank.length) {
        state.index += 1
        const next = session.bank[state.index]
        action = 'next'
        finished = false
        type = next.type
        stage = next.stage
        ruleReply = next.question
      } else {
        state.finished = true
        action = 'end'
        ruleReply = END_TEXT
      }
    } else if (depth < maxDepth) {
      state.followDepth[state.index] = depth + 1
      action = 'probe'
      finished = false
      type = '追问'
      stage = `${current.type}追问`
      isFollowUp = 1
      ruleReply = PROBE_TEXT[Math.min(depth, PROBE_TEXT.length - 1)]
    } else if (state.index + 1 < session.bank.length) {
      state.index += 1
      const next = session.bank[state.index]
      action = 'next'
      finished = false
      type = next.type
      stage = next.stage
      ruleReply = next.question
    } else {
      state.finished = true
      action = 'end'
      ruleReply = END_TEXT
    }
  }

  send('meta', {
    type,
    stage,
    index: state.index,
    total: session.bank.length,
    finished,
  })

  if (action === 'follow' || action === 'probe') {
    // 追问话术交给模型生成，但先校验再推：模型偶尔会把原题复述一遍，
    // 那种内容推给候选人很出戏，命中就退回规则文案。
    const recent = sessionService.listRecentMessages(sid, 10)
    const history = recent.filter((m, i) => !(i === recent.length - 1 && m.role === 'user'))
    const streamed = await llmClient.generateReply(
      {
        profile: state.profile,
        scene: 'followUp',
        question: current?.question || '',
        userAnswer: text,
        history,
        followPlan: plan.length
          ? plan[Math.min(Math.max(0, (nextDepth || depth + 1) - 1), plan.length - 1)]
          : '',
      },
      { maxTokens: 260 },
    )

    if (streamed && streamed.trim() && !looksRepeated(streamed.trim(), current?.question)) {
      reply = streamed.trim()
      usedLlm = true
    } else {
      reply = ruleReply
    }
    send('delta', { text: reply })
  } else {
    // 开场、下一题、收尾：题库原题直接送出，不需要模型，也不流式
    reply = ruleReply
    send('delta', { text: reply })
  }

  if (reply && reply !== END_TEXT) {
    sessionService.addMessage({
      sid,
      userId,
      role: 'ai',
      type,
      stage,
      content: reply,
      isFollowUp,
    })
  }

  state.finished = finished
  sessionService.saveSessionState(sid, state)

  send('done', {
    sessionId: sid,
    reply,
    type,
    stage,
    isFollowUp,
    index: state.index,
    total: session.bank.length,
    answered: Object.keys(state.answeredSet || {}).length,
    finished,
    llmUsed: usedLlm,
  })

  if (!closed) res.end()
})

// ======================================================================
// 语音转写（需登录，可选增强通道）
// 未配置 ASR 或调用失败时返回空文本 + degraded 标记，前端据此回退到浏览器
// 识别结果或文字输入。这里永远返回 200，避免把答题流程卡在语音环节上。
// ======================================================================
const asrUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.asr.maxSize, files: 1 },
})

app.post('/api/asr/transcribe', authRequired, (req, res) => {
  asrUpload.single('audio')(req, res, async (err) => {
    if (err) {
      // 超限、字段名不对、传输中断都归到同一处理：让前端退回文字输入
      return res.json({ text: '', degraded: true, reason: 'upload_failed' })
    }
    if (!req.file || !req.file.buffer || !req.file.buffer.length) {
      return res.json({ text: '', degraded: true, reason: 'no_audio' })
    }
    const result = await asrClient.transcribe(req.file.buffer, req.file.mimetype)
    res.json(result)
  })
})

// ======================================================================
// 任务 3：评估报告（需登录）
// ======================================================================
const clampScore = (n) => Math.min(95, Math.max(40, Math.round(n)))

const DIMENSION_META = {
  逻辑表达: {
    good: '已围绕问题完成作答，能够表达自己的基本思路。',
    weakness: '回答结构偏松散，观点与论据之间缺少衔接，容易出现想到哪说到哪的情况。',
    plan: '用 STAR 框架做每日 3 分钟口述练习：情境一句、任务一句、行动三点、结果一个数字。',
  },
  专业度: {
    good: '回答涉及岗位相关内容，具备一定的专业认知基础。',
    weakness: '岗位相关的专业细节讲得不够深，缺少工具、方法或流程层面的表述。',
    plan: '整理岗位 JD 的 5 个关键词，各准备一个能讲 90 秒的真实案例，并补上专业术语。',
  },
  项目深度: {
    good: '能够介绍自己参与过的项目，具备项目讲述的基础素材。',
    weakness: '项目描述停留在「做了什么」，缺少难点、取舍和可量化的结果。',
    plan: '为每个项目补齐「背景-难点-方案-结果」四要素，重点用数据说明个人贡献。',
  },
  抗压能力: {
    good: '被追问后仍能持续展开说明，回答没有因压力而明显缩水。',
    weakness: '被追问后回答明显变短，说明首次作答没有准备到追问深度，压力下容易词穷。',
    plan: '每题准备三层内容：一句话结论、两条支撑理由、一个可量化结果。被追问时先复述问题再展开，避免越答越短。',
  },
  表达流畅度: {
    good: '作答过程中语速与停顿控制平稳，表达连贯，听感自然。',
    weakness: '语速与停顿控制不够稳定，出现明显长停顿或口头禅，影响听感。',
    plan: '用手机录一段 90 秒自我介绍并回放，只统计口头禅个数、超过 2 秒的停顿次数和每分钟字数，逐次把口头禅压到 2 个以内、长停顿压到 1 次以内。',
  },
}

const buildReport = async (session, previousScores) => {
  const state = session.state
  // 去重：完全重复的回答只计一次，避免重复内容重复加分
  const uniqueAnswers = [...new Set((state.answers || []).map((a) => (a || '').trim()))].filter(Boolean)
  const all = uniqueAnswers.join('')
  const avgLength = all.length / Math.max(uniqueAnswers.length, 1)
  const starHits = ['STAR', '情境', '任务', '行动', '结果'].filter((w) =>
    all.includes(w),
  ).length
  // 数字按“不同数字”去重计数并封顶，避免重复数字反复累加把分数顶到上限
  const uniqueNumbers = [...new Set(all.match(/\d+/g) || [])]
  const numberHits = Math.min(uniqueNumbers.length, 6)
  const profileKeywords = (state.profile && state.profile.keywords) || []
  // 岗位关键词命中：字面优先，字面未命中再用语义相似度兜底；未命中项沉淀进长期画像
  const hitKeywords = await semanticMatch.matchedKeywords(all, profileKeywords)
  const keywordHits = hitKeywords.length
  const missingKeywords = profileKeywords.filter((k) => !hitKeywords.includes(k))
  // 被追问无论触发式（followed）还是引导式（probed），都计入抗压/深度
  const followCount =
    Object.keys(state.followed || {}).length + Object.keys(state.probed || {}).length
  const answeredCount = Object.keys(state.answeredSet || {}).length

  // 字数只做轻微贡献并封顶，避免"话多但空"得高分；权重向 STAR 结构、数字指标、岗位关键词倾斜
  const lenBonus = Math.min(avgLength, 120) / 10
  const answerCount = Math.min(uniqueAnswers.length, 6)
  // 抗压口径（第四阶段 4.1）：看「被追问之后还能不能维持作答质量」。
  // 旧口径按被追问次数加分，逻辑是反的——被追得越多恰恰说明第一次没说清。
  // 这里比较同一题首次作答与追问后作答的字数：还能展开说明说明有货可讲，
  // 越答越短说明词穷。全程没被追问，视为一次说清，按满分维持度计。
  const lens = state.answerLens || {}
  const probedIdx = Object.keys(lens).filter((k) => (lens[k] || []).length > 1)
  const ratios = probedIdx.map((k) => {
    const arr = lens[k] || []
    const first = arr[0] || 1
    const rest = arr.slice(1)
    const avgAfter = rest.reduce((a, b) => a + b, 0) / Math.max(rest.length, 1)
    return Math.min(avgAfter / Math.max(first, 1), 1.3)
  })
  const maintain = ratios.length
    ? ratios.reduce((a, b) => a + b, 0) / ratios.length
    : 1
  const stressScore = 48 + Math.round(maintain * 28) + answerCount * 2 - probedIdx.length * 1.5

  const scores = [
    { name: '逻辑表达', score: clampScore(54 + starHits * 6 + lenBonus) },
    { name: '专业度', score: clampScore(54 + keywordHits * 6 + answerCount * 2) },
    { name: '项目深度', score: clampScore(50 + numberHits * 4 + followCount * 4) },
    { name: '抗压能力', score: clampScore(stressScore) },
  ]

  // 第五维：表达流畅度。只在存在有效语音作答时出现——文字作答拿不到录音时长
  // 与停顿数据，凭空给一项分数会让不同场次的总分不可比，因此宁可缺项。
  // 算分口径与其他四维一致：规则加减后夹到 40-95，模型不参与改分。
  const speech = summarizeSpeech(state.speechMetrics || [])
  if (speech) scores.push({ name: '表达流畅度', score: clampScore(speech.score), speech })

  const sorted = [...scores].sort((a, b) => a.score - b.score)
  const weaknesses = sorted.slice(0, 2).map((item) => {
    const meta = DIMENSION_META[item.name]
    return {
      name: item.name,
      title: `${item.name}（${item.score} 分）`,
      detail: [
        meta.good && `可取：${meta.good}`,
        meta.weakness && `不足：${meta.weakness}`,
      ].filter(Boolean).join('；'),
    }
  })
  const plan = sorted.slice(0, 2).map((item) => ({
    name: item.name,
    title: `${item.name}提升计划`,
    detail: DIMENSION_META[item.name].plan,
  }))

  // 跨场次复盘：与上一场各维度分数对比（首场无历史则为 null）
  let comparison = null
  if (previousScores && typeof previousScores === 'object') {
    const deltas = {}
    scores.forEach((s) => {
      const prev = previousScores[s.name]
      if (prev != null) deltas[s.name] = s.score - prev
    })
    if (Object.keys(deltas).length) {
      comparison = {
        previous: previousScores,
        deltas,
        improved: Object.entries(deltas).filter(([, d]) => d > 0).map(([n]) => n),
        declined: Object.entries(deltas).filter(([, d]) => d < 0).map(([n]) => n),
      }
    }
  }

  const progressNote =
    comparison && comparison.improved.length
      ? `较上一场，「${comparison.improved.join('、')}」有所提升。`
      : ''
  const summary = `本次模拟面试共回答 ${answeredCount} / ${session.bank.length} 道题，题目由简历向量检索生成${
    session.degraded ? '（已降级为默认题库）' : ''
  }${followCount ? `，其中被追问 ${followCount} 次` : ''}。${progressNote}建议优先补齐「${sorted[0].name}」短板。`

  // 阶段五 5.3：岗位匹配度（只有贴了 JD 的场次才生成）。
  // 结果缓存进 state_json：同一场重复生成报告不再重复调用模型，历史回看也能读到。
  let jobMatch = state.jobMatch || null
  if (!jobMatch && state.jd) {
    try {
      jobMatch = await matchJd({
        jd: state.jd,
        resumeText: sessionService.getResumeRaw(session.resume_id),
        answersText: all,
      })
    } catch (e) {
      console.warn('[JDMatch] 生成失败，报告不展示匹配度：', (e && e.message) || e)
    }
    if (jobMatch) state.jobMatch = jobMatch
  }

  return {
    position: (state.profile && state.profile.position) || '',
    total: session.bank.length,
    answered: answeredCount,
    finished: state.finished,
    degraded: !!session.degraded,
    retrieved: session.retrieved,
    scores,
    speech,
    weaknesses,
    plan,
    missingKeywords,
    comparison,
    summary,
    jobMatch,
  }
}

// ======================================================================
// 第四阶段 4.2：逐题复盘（参考答法 + 遗漏要点）
// 与总分口径分开：分数仍由规则引擎算，模型只负责「这题该怎么答、你漏了什么」，
// 不参与改分，避免同一场次出现两套互相矛盾的评价。
// ======================================================================
const buildReviewPairs = (session) => {
  const state = session.state || {}
  const bank = session.bank || []
  const log = Array.isArray(state.answerLog) ? state.answerLog : []
  const grouped = new Map()
  log.forEach((item) => {
    if (!item || typeof item.i !== 'number') return
    if (!grouped.has(item.i)) grouped.set(item.i, { first: '', follow: [] })
    const slot = grouped.get(item.i)
    if (!slot.first) slot.first = String(item.t || '')
    else slot.follow.push(String(item.t || ''))
  })
  return [...grouped.entries()]
    .sort((a, b) => a[0] - b[0])
    .slice(0, 8)
    .map(([i, slot]) => ({
      i: i + 1,
      q: (bank[i] && bank[i].question) || '',
      first: slot.first.slice(0, 600),
      follow: slot.follow.slice(0, 2).map((t) => t.slice(0, 300)),
    }))
}

// 模型输出清洗：题号必须能对上本场题目，条数与字数设上限，避免长篇大论撑爆报告页
const sanitizeReviews = (raw, pairs) => {
  if (!Array.isArray(raw)) return []
  const byIndex = new Map(pairs.map((p) => [p.i, p]))
  const pick = (arr, max, limit) =>
    (Array.isArray(arr) ? arr : [])
      .map((s) => String(s || '').replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .slice(0, max)
      .map((s) => s.slice(0, limit))
  const out = []
  raw.forEach((item, idx) => {
    if (!item || typeof item !== 'object') return
    const fallback = pairs[idx] ? pairs[idx].i : NaN
    const i = Number(item.i) || fallback
    const pair = byIndex.get(i)
    if (!pair) return
    const ref = pick(item.ref, 3, 60)
    const missed = pick(item.missed, 3, 50)
    if (!ref.length && !missed.length) return
    out.push({ i, question: pair.q, ref, missed })
  })
  return out
}

app.post('/api/report/reviews', authRequired, async (req, res) => {
  const { sessionId } = req.body || {}
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return res.status(400).json({ message: '缺少 sessionId' })
  }
  const session = sessionService.getSession(sessionId.trim(), req.user.id)
  if (!session) {
    return res.status(404).json({ message: '未找到面试记录' })
  }
  if (!session.state || !session.state.finished) {
    return res.status(409).json({ message: '面试尚未完成，无法逐题复盘' })
  }
  // 已生成过直接返回缓存：同一场次反复打开报告不重复消耗模型调用
  if (Array.isArray(session.state.reviews)) {
    const cached = session.state.reviews
    return res.json({ reviews: cached, cached: true, degraded: !cached.length })
  }

  const pairs = buildReviewPairs(session)
  if (!pairs.length) {
    return res.json({ reviews: [], cached: false, degraded: true })
  }

  // 首次生成偶发空数组（模型输出被截断或多包了一层对象），重试一次再降级：
  // 复盘是报告里用户最想看的内容，宁可多花十几秒也别直接给空态
  let reviews = []
  for (let attempt = 0; attempt < 2 && !reviews.length; attempt++) {
    const raw = await llmClient.generateStructuredArray(
      {
        profile: session.state.profile,
        scene: 'review',
        reviewInput: JSON.stringify(pairs),
      },
      { timeoutMs: 45000, maxTokens: 2200, temperature: 0.3 },
    )
    reviews = sanitizeReviews(raw, pairs)
  }
  if (reviews.length) {
    session.state.reviews = reviews
    sessionService.saveSessionState(session.session_id, session.state)
  }
  res.json({ reviews, cached: false, degraded: !reviews.length })
})

// 整场时间到 / 用户主动结束：只做收尾标记，报告照常生成
// 与 /api/chat 的「答完题」不同，这里不产生新问答，仅把状态置为已完成
app.post('/api/interview/end', authRequired, async (req, res) => {
  const { sessionId } = req.body || {}
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return res.status(400).json({ message: '缺少 sessionId' })
  }
  const sid = sessionId.trim()
  const session = sessionService.getSession(sid, req.user.id)
  if (!session) {
    return res.status(404).json({ message: '会话不存在，请先开始面试' })
  }
  const state = session.state || {}
  state.finished = true
  sessionService.saveSessionState(sid, state)
  sessionService.markFinished(sid)
  res.json({ sessionId: sid, finished: true })
})

app.post('/api/report', authRequired, async (req, res) => {
  const { sessionId } = req.body || {}
  if (typeof sessionId !== 'string' || !sessionId.trim()) {
    return res.status(400).json({ message: '缺少 sessionId' })
  }
  const session = sessionService.getSession(sessionId.trim(), req.user.id)
  if (!session) {
    return res.status(404).json({ message: '未找到面试记录，请先完成一次模拟面试' })
  }
  // 未完成场次不出报告：不落库、不写长期画像，避免污染跨场次对比基线
  if (!session.state || !session.state.finished) {
    return res.status(409).json({ message: '面试尚未完成，无法生成评估报告' })
  }
  // 幂等：已生成过报告则直接返回缓存，不重复调用模型、不重复计入画像场次
  if (Array.isArray(session.scores) && session.scores.length) {
    return res.json({
      position: session.position,
      total: session.bank.length,
      answered: Object.keys(session.state.answeredSet || {}).length,
      finished: true,
      degraded: !!session.degraded,
      retrieved: session.retrieved,
      scores: session.scores,
      speech: (session.scores || []).find((s) => s.name === '表达流畅度')?.speech || null,
      weaknesses: session.weaknesses || [],
      plan: session.plan || [],
      missingKeywords: [],
      comparison: session.comparison || null,
      summary: session.summary || '',
      // 阶段五 5.3：重复打开报告时同样返回岗位匹配度（缓存态）
      jobMatch: (session.state && session.state.jobMatch) || null,
    })
  }
  // 读取长期画像中的上一场分数，用于跨场次复盘对比；首场无历史则为 null
  const memory = profileService.getProfile(req.user.id)
  const report = await buildReport(session, memory.lastScores)

  // Lv2：模型结合实际回答生成弱点说明与改进建议；评分仍由规则计算。
  // 任一模型调用失败（未配置/超时/限流/报错）保留规则模板文案，不影响报告生成。
  try {
    const answersText = (session.state.answers || []).join('；')
    const recent = sessionService.listRecentMessages(sessionId, 12)
    const profile = session.state.profile
    const position = (profile && profile.position) || '目标岗位'

    await Promise.all(
      report.weaknesses.map(async (w) => {
        const parsed = await llmClient.generateStructuredReply({
          profile,
          scene: 'comment',
          question: `评估维度：${w.name}；目标岗位：${position}。请结合候选人本场回答点评。`,
          userAnswer: answersText,
          history: recent,
        })
        // 解析出可取之处与不足才覆盖模板；任一缺失或解析失败保留规则模板文案
        if (parsed && (parsed.good || parsed.weak)) {
          const good = String(parsed.good || '').trim()
          const weak = String(parsed.weak || '').trim()
          w.detail = [good && `可取：${good}`, weak && `不足：${weak}`].filter(Boolean).join('；')
        }
      }),
    )
    await Promise.all(
      report.plan.map(async (p) => {
        const parsed = await llmClient.generateStructuredReply({
          profile,
          scene: 'suggestion',
          question: `针对「${p.name}」短板，结合目标岗位：${position}，给一条可落地的改进建议。`,
          userAnswer: answersText,
          history: recent,
        })
        if (parsed && parsed.action && String(parsed.action).trim()) {
          p.detail = String(parsed.action).trim()
        }
      }),
    )
  } catch (e) {
    console.warn('[LLM] 报告点评/建议生成失败，保留规则模板：', e.message)
  }

  sessionService.saveReport(sessionId, report)
  // 岗位匹配度缓存写回 state_json：下次打开报告直接命中，不再调用模型
  if (report.jobMatch) {
    try {
      sessionService.saveSessionState(sessionId, session.state)
    } catch (e) {
      console.warn('[JDMatch] 缓存写入失败（不阻断报告）：', e.message)
    }
  }
  // 沉淀本场薄弱维度、缺失关键词与分数进长期画像，供下次选题侧重；失败不阻断报告
  try {
    profileService.upsertAfterReport(req.user.id, report)
  } catch (e) {
    console.warn('[Memory] 长期画像更新失败（不阻断报告）：', e.message)
  }
  res.json(report)
})

// 重置会话（删除该场记录及其关联简历，避免残留孤立简历行）
app.post('/api/reset', authRequired, (req, res) => {
  const { sessionId } = req.body || {}
  if (sessionId) {
    const db = require('./db').getDb()
    const session = db
      .prepare('SELECT resume_id FROM interview_sessions WHERE session_id=? AND user_id=?')
      .get(sessionId, req.user.id)
    db.prepare('DELETE FROM interview_messages WHERE session_id=? AND user_id=?').run(
      sessionId,
      req.user.id,
    )
    db.prepare('DELETE FROM interview_sessions WHERE session_id=? AND user_id=?').run(
      sessionId,
      req.user.id,
    )
    if (session && session.resume_id != null) {
      db.prepare('DELETE FROM resumes WHERE id=? AND user_id=?').run(
        session.resume_id,
        req.user.id,
      )
    }
  }
  res.json({ ok: true })
})

// 历史场次列表 / 单场明细
app.get('/api/sessions', authRequired, (req, res) => {
  const { limit, offset } = req.query
  const result = sessionService.listSessions(req.user.id, { limit, offset })
  res.json({ sessions: result.list, total: result.total })
})

app.get('/api/sessions/:sid', authRequired, (req, res) => {
  const detail = sessionService.getSessionDetail(req.params.sid, req.user.id)
  if (!detail) return res.status(404).json({ message: '未找到该场面试记录' })
  res.json(detail)
})

// ======================================================================
// 任务 4：岗位推荐（语义扩展双轨制，已去除重复岗位）
// ======================================================================
const JOBS = [
  { name: '销售实习生', skills: ['销售', '客户', '门店', '成交', '沟通', '陈列', '地推', '业绩'], description: '负责门店客户接待、产品讲解与成交转化，达成销售业绩目标。' },
  { name: '前端开发实习生', skills: ['Vue', 'JavaScript', 'HTML', 'CSS', '前端', '组件', 'TypeScript', 'React'], description: '参与 Web 前端页面开发与组件维护，熟悉 Vue/React 生态。' },
  { name: '课程顾问', skills: ['课程', '家长', '教育', '转化', '沟通', '销售', '续费', '咨询'], description: '为家长与学员提供课程咨询，完成试听转化与续费跟进。' },
  { name: '运营实习生', skills: ['运营', '活动', '数据', '文案', '社群', '用户', '增长', '公众号'], description: '负责线上活动策划、社群运营与内容文案，跟踪数据并优化转化。' },
  { name: 'AI 算法实习生', skills: ['Python', '机器学习', '深度学习', '算法', 'NLP', '大模型', 'PyTorch', 'TensorFlow'], description: '参与 AI 模型训练与调优，熟悉机器学习/深度学习框架。' },
  { name: '产品经理实习生', skills: ['产品', '需求', '原型', 'Axure', '用户', '调研', 'PRD', '数据分析'], description: '协助产品需求调研、原型设计与项目跟进，输出 PRD 文档。' },
  { name: '新媒体运营', skills: ['短视频', '抖音', '小红书', '文案', '剪辑', '涨粉', '内容'], description: '负责短视频与图文内容策划、剪辑与发布，提升账号粉丝与互动。' },
  { name: '后端开发', skills: ['Java', 'Node.js', 'Python', 'SQL', 'API', '数据库', '微服务', '高并发'], description: '负责服务端接口与架构设计。' },
  { name: '测试工程师', skills: ['测试用例', '自动化测试', 'Selenium', 'Bug', '质量', 'Postman', '接口测试'], description: '保障产品质量，编写测试用例。' },
  { name: 'UI设计师', skills: ['Figma', 'PS', '交互', '视觉', '排版', '色彩', '原型', 'UI'], description: '负责产品界面的视觉与交互设计。' },
  { name: '人力资源(HR)', skills: ['招聘', '简历', '面试', '员工关系', '绩效', '培训', '沟通', '人力资源'], description: '负责招聘、培训与员工关系管理。' },
  { name: '数据分析师', skills: ['Excel', 'SQL', 'Python', '数据', '报表', 'BI', '统计学', '可视化'], description: '负责业务数据的提取、清洗与分析。' },
  { name: '财务实习生', skills: ['Excel', '财务', '会计', '审计', '报表', '税务', '对账'], description: '协助进行财务核算与对账。' },
  { name: '行政助理', skills: ['办公软件', '沟通', '会务', '行政', '采购', '组织', '协调'], description: '负责日常行政后勤与会务安排。' },
]

const semanticMap = {
  销售: ['客户', '成交', '业绩', '谈判', '沟通', '门店', '地推', '推销', '签单', '促单', '转化', '销售'],
  前端: ['Vue', 'React', '页面', '跨域', '交互', 'Axios', '组件', 'HTML', 'CSS', 'JavaScript', 'TypeScript', '前端', 'Web', '网页'],
  产品经理: ['需求', '画图', '原型', '用户', '体验', '逻辑', 'Axure', 'PRD', '调研', '产品', '竞品', '功能'],
  数据: ['Excel', 'SQL', '分析', '报表', '算法', '统计', 'Python', '机器学习', '数据', '建模', '可视化'],
  运营: ['活动', '文案', '社群', '用户', '增长', '公众号', '转化', '内容', '运营', '拉新', '留存'],
  新媒体: ['短视频', '抖音', '小红书', '文案', '剪辑', '涨粉', '内容', '新媒体', '直播', 'B站', '视频号'],
  AI: ['Python', '机器学习', '深度学习', '算法', 'NLP', '大模型', 'PyTorch', 'TensorFlow', 'AI', 'CV', '模型'],
  后端: ['Java', 'Node.js', 'Python', 'SQL', 'API', '数据库', 'Spring', '服务端'],
  测试: ['用例', '自动化', 'Bug', '质量', 'Postman', '接口', '回归'],
  HR: ['招聘', '简历', '面试', '员工', '绩效', '薪酬', '考勤'],
  财务: ['会计', '审计', '发票', '对账', '税务', '报表', '报销'],
  设计: ['Figma', 'PS', 'Sketch', '视觉', '交互', '色彩', '排版', 'UI'],
  行政: ['办公软件', '沟通', '会务', '行政', '采购', '组织', '协调'],
  课程: ['课程', '家长', '教育', '转化', '沟通', '销售', '续费', '咨询'],
}

const DIRECT_WEIGHT = 10
const ASSOCIATED_WEIGHT = 6
const MAX_MATCH = 95

app.post('/api/match-jobs', authRequired, (req, res) => {
  const { resumeText } = req.body || {}
  const raw = typeof resumeText === 'string' ? resumeText.trim() : ''
  const text = raw.toLowerCase()

  if (text.length < 20) {
    const defaults = JOBS.slice(0, 3).map((job) => ({
      name: job.name,
      match: 0,
      reason: '简历内容较少，已为你推荐热门岗位，上传完整简历可获得更精准匹配。',
      description: job.description,
    }))
    return res.json({ jobs: defaults, defaulted: true })
  }

  const associatedCoreHits = {}
  for (const [core, words] of Object.entries(semanticMap)) {
    const hitWords = words.filter((w) => text.includes(w.toLowerCase()))
    if (hitWords.length > 0) associatedCoreHits[core] = hitWords
  }

  const matched = JOBS.map((job) => {
    let directScore = 0
    let associatedScore = 0
    const directHits = []
    const associatedHits = []

    for (const skill of job.skills) {
      const skillLower = skill.toLowerCase()
      if (text.includes(skillLower)) {
        directScore += DIRECT_WEIGHT
        directHits.push(skill)
        continue
      }
      for (const [core] of Object.entries(semanticMap)) {
        const coreLower = core.toLowerCase()
        const isRelated =
          skillLower === coreLower ||
          skillLower.includes(coreLower) ||
          coreLower.includes(skillLower)
        if (isRelated && associatedCoreHits[core]) {
          associatedScore += ASSOCIATED_WEIGHT
          associatedHits.push({ core, words: associatedCoreHits[core] })
          break
        }
      }
    }

    const totalPossible = job.skills.length * DIRECT_WEIGHT
    const match = Math.min(
      MAX_MATCH,
      Math.round(((directScore + associatedScore) / totalPossible) * 100),
    )

    let reason
    if (associatedHits.length > 0) {
      const allAssocWords = [...new Set(associatedHits.flatMap((h) => h.words))]
      const cores = [...new Set(associatedHits.map((h) => h.core))]
      reason = `检测到您简历中有「${allAssocWords.slice(0, 3).join('、')}」等词汇，与「${job.name}」岗位所需的「${cores.slice(0, 2).join('、')}」能力高度契合。`
      if (directHits.length > 0) reason += `同时直接命中「${directHits.slice(0, 2).join('、')}」等关键词。`
    } else if (directHits.length > 0) {
      reason = `你的简历中提到了「${directHits.slice(0, 3).join('、')}」等关键词，与「${job.name}」高度匹配。`
    } else {
      reason = `你的简历暂未出现「${job.name}」的核心技能关键词，建议补充相关经历。`
    }

    return { name: job.name, match, reason, description: job.description }
  })

  const top = matched.sort((a, b) => b.match - a.match).slice(0, 3)
  res.json({ jobs: top, defaulted: false })
})

// ======================================================================
// 简历诊断：四维规则打分 + 模型点评
// 分数完全由规则计算（同一简历同一 JD 得分恒定），模型只把证据写成建议；
// 模型未配置 / 超时 / 输出不可解析时回退模板，诊断本身不降级。
// ======================================================================
const extractJsonObject = (text) => {
  const m = String(text || '').match(/\{[\s\S]*\}/)
  if (!m) return null
  try {
    return JSON.parse(m[0])
  } catch (e) {
    return null
  }
}

app.post('/api/resume/diagnose', authRequired, async (req, res) => {
  const { resumeText, jd: rawJd, position } = req.body || {}
  const resume = typeof resumeText === 'string' ? resumeText.trim() : ''
  if (resume.length < 30) {
    return res.status(400).json({ message: '简历内容过短，至少 30 字才能诊断' })
  }
  const jdText = typeof rawJd === 'string' ? rawJd.trim() : ''

  // JD 走与开考完全相同的结构化路径，保证「诊断的判断标准」和「出题的判断标准」一致
  let jd = null
  if (jdText) {
    try {
      jd = await parseJd(jdText)
    } catch (e) {
      console.warn('[Diagnose] JD 解析失败，改用岗位技能词：', (e && e.message) || e)
    }
  }

  const positionText = String(position || (jd && jd.role) || '').trim()
  const job = JOBS.find(
    (j) => positionText && (positionText.includes(j.name) || j.name.includes(positionText)),
  )
  const result = diagnoseResume({
    resumeText: resume,
    jd,
    position: positionText,
    positionSkills: job ? job.skills : [],
  })

  // 模型点评：只改写文案，不改分数
  let degraded = false
  if (llmClient.isLlmConfigured()) {
    try {
      const content = await llmClient.chatCompletion(buildSummaryPrompt(result), {
        timeoutMs: 30000,
        maxTokens: 600,
        scene: 'resume_diagnose',
      })
      const obj = content ? extractJsonObject(content) : null
      if (obj && typeof obj.summary === 'string' && obj.summary.trim()) {
        result.summary = obj.summary.trim().slice(0, 240)
        const advice = Array.isArray(obj.advice)
          ? obj.advice.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 80)).slice(0, 3)
          : []
        if (advice.length) result.advice = advice
      } else {
        degraded = true
      }
    } catch (e) {
      degraded = true
      console.warn('[Diagnose] 模型点评失败，回退模板：', (e && e.message) || e)
    }
  } else {
    degraded = true
  }
  if (!result.advice || !result.advice.length) {
    result.advice = (result.suggestions || []).map((s) => s.text)
  }

  res.json({
    ...result,
    jdUsed: Boolean(jd),
    degraded,
    generatedAt: new Date().toISOString(),
  })
})

// ======================================================================
// PDF 简历上传解析：抽取纯文本返回，前端填入简历框后再走匹配 / 选题
// ======================================================================
app.post('/api/resume/parse-pdf', authRequired, (req, res) => {
  upload.single('file')(req, res, async (err) => {
    if (err) {
      return res.status(400).json({ message: err.message || '文件上传失败' })
    }
    if (!req.file) {
      return res.status(400).json({ message: '请选择 PDF 简历文件' })
    }
    try {
      const { text, chars } = await extractPdfText(req.file.buffer)
      res.json({ text, chars, filename: req.file.originalname })
    } catch (e) {
      res.status(400).json({ message: e.message || 'PDF 解析失败，请改用粘贴简历' })
    }
  })
})

// ======================================================================
// 统一错误处理：解析失败/异常一律返回 JSON，不向前端泄露堆栈与服务器绝对路径
// ======================================================================
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ message: '请求体不是合法的 JSON' })
  }
  console.error('[Error]', err && err.message)
  const status = err.status || err.statusCode || 500
  res.status(status).json({
    message: status === 500 ? '服务器内部错误，请稍后重试' : err.message,
  })
})

// ======================================================================
// 启动：先初始化数据库，再监听端口
// ======================================================================
async function start() {
  await initDatabase()
  app.listen(config.port, () => {
    console.log(`🚀 后端服务已启动：http://localhost:${config.port}`)
  })
}

start().catch((e) => {
  console.error('后端启动失败：', e)
  process.exit(1)
})
