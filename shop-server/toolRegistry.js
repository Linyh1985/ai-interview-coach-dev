// 工具注册表：把后端现有能力封装为模型可调用的工具（Function Calling）。
// 护栏：工具只返回接地素材（长期画像、本场候选题）；选题推进、流程状态、四维评分
// 仍由规则引擎决定，模型不能通过工具改分、跳过必问项或凭空编造题目。
const profileService = require('./profileService')

// OpenAI 兼容的工具 schema 定义，随 /chat/completions 的 tools 字段下发
const TOOL_DEFINITIONS = [
  {
    type: 'function',
    function: {
      name: 'get_profile',
      description: '读取当前候选人的跨场次长期画像：反复偏弱的维度、高频缺失关键词、历史岗位与上一场分数。用于让追问贴合其历史短板。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'retrieve_questions',
      description: '从本场已检索题库中按题型或关键词筛选候选题，供追问参考；题目均来自检索结果，不由模型生成。',
      parameters: {
        type: 'object',
        properties: {
          type: { type: 'string', description: '题型，如 技术 / 项目 / 行为' },
          keyword: { type: 'string', description: '想聚焦的关键词' },
        },
        required: [],
      },
    },
  },
]

function safeProfile(userId) {
  try { return profileService.getProfile(userId) } catch { return null }
}

// 执行工具，返回 { ok, result }；result 为可 JSON 序列化对象。
// ctx 由后端注入：{ userId, session, state }，模型无法直接传入用户身份。
function executeTool(name, args, ctx) {
  const a = args && typeof args === 'object' ? args : {}
  try {
    if (name === 'get_profile') {
      const p = safeProfile(ctx && ctx.userId)
      if (!p) return { ok: true, result: { available: false, reason: '画像暂不可用' } }
      return {
        ok: true,
        result: {
          available: true,
          weakDimensions: p.weakDimensions,
          missingKeywords: p.missingKeywords,
          positions: p.positions,
          sessionsCount: p.sessionsCount,
          lastScores: p.lastScores,
        },
      }
    }

    if (name === 'retrieve_questions') {
      const bank = (ctx && ctx.session && ctx.session.bank) || []
      const type = (a.type || '').trim()
      const keyword = (a.keyword || '').trim()
      const questions = bank
        .filter((q) => !type || q.type === type)
        .filter((q) => !keyword
          || (q.question || '').includes(keyword)
          || (q.keywords || []).some((k) => String(k).includes(keyword)))
        .slice(0, 5)
        .map((q) => ({
          id: q.id,
          type: q.type,
          stage: q.stage,
          question: q.question,
          keywords: q.keywords || [],
        }))
      return { ok: true, result: { questions } }
    }

    return { ok: false, result: { reason: `未知工具：${name}` } }
  } catch (e) {
    return { ok: false, result: { reason: (e && e.message) || '工具执行失败' } }
  }
}

module.exports = { TOOL_DEFINITIONS, executeTool }
