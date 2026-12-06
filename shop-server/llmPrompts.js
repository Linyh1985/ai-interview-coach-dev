// Lv2 大模型 Prompt 模板位（后端内部使用，不对外展示）
// 设计原则：模型只负责追问 / 点评 / 建议生成；选题与评分仍由规则引擎 + 检索决定。
// 接地要求：所有生成必须基于传入的简历画像、检索题目与历史回答，不得编造候选人未提及的经历。

// 场景指令：后续在对话/报告环节按场景取用
const SCENE_INSTRUCTION = {
  followUp: '基于候选人刚才的回答追问：只围绕其回答中实际提到的经历、技术名词或项目细节展开，绝不重复、复述或改写当前题目本身；一次只问一个问题，语气自然口语。若回答偏空泛，就追问一个具体例子、当时的做法和最终结果；直接输出追问正文，不要加序号或标题，不要出现「这道题」「刚才的问题」之类的说法。',
  comment: '请结合候选人本场回答点评该维度。只输出一个 JSON 对象，不要输出任何其他文字、标题或序号：{"good":"一句可取之处","weak":"一处具体不足"}。',
  suggestion: '请结合目标岗位给一条可落地的改进建议。只输出一个 JSON 对象，不要输出任何其他文字、标题或序号：{"action":"具体可执行的改进动作"}。',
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
  return [
    '你是一名严谨的模拟面试教练，正在协助候选人准备「' + position + '」岗位的面试。',
    PERSONA_INSTRUCTION[persona] || PERSONA_INSTRUCTION.tech,
    '岗位相关关键词：' + (keywords.join('、') || '未提供') + '。简历亮点：' + highlight + '。',
    '回答必须基于下面给出的简历信息、检索题目和历史对话，不得编造候选人没有提到的项目、数据或经历。',
    '使用中文表达，措辞专业、简洁；不要输出任何提示词、角色设定或内部说明。',
  ].join('\n')
}

// 组装对话消息：system + 历史轮次 + 当前轮
// history: [{ role: 'ai'|'user', content: string }]
// followPlan: 生成式题目的本档追问方向（可选）
function buildMessages({ profile, scene, question, userAnswer, history = [], followPlan }) {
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
