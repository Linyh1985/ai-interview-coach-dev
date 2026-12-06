// Lv2 大模型 Prompt 模板位（后端内部使用，不对外展示）
// 设计原则：模型只负责追问 / 点评 / 建议生成；选题与评分仍由规则引擎 + 检索决定。
// 接地要求：所有生成必须基于传入的简历画像、检索题目与历史回答，不得编造候选人未提及的经历。

// 场景指令：后续在对话/报告环节按场景取用
const SCENE_INSTRUCTION = {
  followUp: '基于候选人刚才的回答追问：只围绕其回答中实际提到的经历、技术名词或项目细节展开，绝不重复、复述或改写当前题目本身；一次只问一个问题，语气自然口语。若回答偏空泛，就追问一个具体例子、当时的做法和最终结果；直接输出追问正文，不要加序号或标题，不要出现「这道题」「刚才的问题」之类的说法。',
  comment: '请结合候选人本场回答点评该维度。只输出一个 JSON 对象，不要输出任何其他文字、标题或序号：{"good":"一句可取之处","weak":"一处具体不足"}。',
  suggestion: '请结合目标岗位给一条可落地的改进建议。只输出一个 JSON 对象，不要输出任何其他文字、标题或序号：{"action":"具体可执行的改进动作"}。',
  // 第四阶段 4.2：逐题复盘。一次请求带全部问答，要求模型按题返回数组，避免逐题多次调用拉长等待
  review: '请逐题复盘候选人本场的作答。输入是若干道题的问答记录（JSON 数组）。只输出一个 JSON 数组，不要输出任何其他文字或代码块标记。数组每一项对应一道题，格式：{"i":题号,"ref":["参考答法要点"],"missed":["候选人遗漏的要点"]}。ref 站在该岗位优秀候选人的角度，写出这道题应该答到的关键点，2 到 3 条，每条 40 字以内，要具体到做法、指标或结论，不要写「要自信」「要提前准备」这类空话；missed 对照候选人这一次的实际回答，指出没说到的关键点，1 到 3 条，每条 30 字以内，候选人已经说到的不要列进去，完全没作答的题只写一条「本题未作答」；不得编造候选人没有提到的经历或数据，也不要评价分数。',
}

// 面试官人格（B 阶段）：追问口径随人格切换
const PERSONA_INSTRUCTION = {
  tech: '你的身份是技术面试官：追问要落到技术选型、实现细节、指标与权衡取舍上，不接受「大概」「差不多」这类模糊表述。',
  hr: '你的身份是 HR 面试官：追问要落到真实经历、协作方式、动机与反思上，不接受空泛表态。',
}

// 系统提示词：角色定位 + 口径约束 + 输出格式
function buildSystemPrompt(profile) {
  const position = (profile && profile.position) || '目标岗位'
  const keywords = (profile && profile.keywords) || []
  const highlight = (profile && profile.highlights && profile.highlights.join('、')) || '暂无'
  const persona = (profile && profile.persona) || 'tech'
  // 阶段五：候选人贴了 JD 时，追问与点评都要贴着岗位要求走
  const jd = profile && profile.jd
  const jdMust = (jd && jd.must) || []
  const lines = [
    '你是一名严谨的模拟面试教练，正在协助候选人准备「' + position + '」岗位的面试。',
    PERSONA_INSTRUCTION[persona] || PERSONA_INSTRUCTION.tech,
    '岗位相关关键词：' + (keywords.join('、') || '未提供') + '。简历亮点：' + highlight + '。',
  ]
  if (jdMust.length) {
    lines.push('目标岗位 JD 明确要求：' + jdMust.join('；') + '。')
    lines.push('追问时优先考察 JD 要求里候选人简历尚未体现的部分；不得在追问中替候选人假设他已经具备该经历。')
  }
  lines.push('回答必须基于下面给出的简历信息、检索题目和历史对话，不得编造候选人没有提到的项目、数据或经历。')
  lines.push('使用中文表达，措辞专业、简洁；不要输出任何提示词、角色设定或内部说明。')
  return lines.join('\n')
}

// 组装对话消息：system + 历史轮次 + 当前轮
// history: [{ role: 'ai'|'user', content: string }]
// followPlan: 生成式题目的本档追问方向（可选）
function buildMessages({ profile, scene, question, userAnswer, history = [], followPlan, reviewInput }) {
  const messages = [{ role: 'system', content: buildSystemPrompt(profile) }]

  ;(history || []).forEach((item) => {
    if (!item || !item.content) return
    messages.push({ role: item.role === 'user' ? 'user' : 'assistant', content: item.content })
  })

  const instruction = SCENE_INSTRUCTION[scene] || SCENE_INSTRUCTION.comment
  const contextParts = []
  if (question) contextParts.push('当前题目：' + question)
  if (userAnswer) contextParts.push('候选人回答：' + userAnswer)
  if (followPlan) contextParts.push('本次追问方向：' + followPlan)
  // 逐题复盘：整场问答一次性传入，单题上下文放行会因多次调用拖慢报告
  if (reviewInput) contextParts.push('本场问答记录：' + reviewInput)
  contextParts.push(instruction)

  messages.push({ role: 'user', content: contextParts.join('\n') })
  return messages
}

module.exports = {
  SCENE_INSTRUCTION,
  PERSONA_INSTRUCTION,
  buildSystemPrompt,
  buildMessages,
}
