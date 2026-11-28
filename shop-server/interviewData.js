/**
 * 面试题库模板（围绕目标岗位分方向构建技术 / 项目 / 行为三类题库）
 * ---------------------------------------------------------------------
 * 题目不写死岗位与技能，由 resumeParser 解析出的岗位画像动态填充：
 *   {position} → 目标岗位
 *   {skill}    → 简历中命中的技能关键词
 *
 * 每道题结构：
 *   id          题目编号（构建题库时重排）
 *   type        题型：技术 / 项目 / 行为
 *   stage       面试阶段
 *   roles       适用方向：tech 技术开发 / sales 销售商务 / media 新媒体运营 / common 通用行为
 *   question    提问话术
 *   keywords    宽松关键词：用于向量检索文本拼接与"是否有回应"兜底判断
 *   mustKeywords 实质关键词：回答命中才算答到位（收紧完成判定用）
 *   followUps   动态追问：命中 trigger 时不进入下一题，就地追问一次
 */

// 岗位方向识别：按岗位名称与简历关键词匹配，命中即归类；都不命中走通用
const ROLE_PATTERNS = {
  tech: /前端|后端|开发|工程师|算法|Java|Python|Vue|React|JavaScript|TypeScript|机器学习|深度学习|NLP|大模型|模型|数据挖掘|测试|运维|软件|数据库|技术/,
  sales: /销售|商务|门店|零售|客户|成交|陈列|课程顾问|教育|渠道|谈判|导购|客服|招商|跟进/,
  media: /运营|新媒体|文案|社群|直播|自媒体|推广|活动策划|内容|短视频|编辑|品牌宣传|策划/,
}

/**
 * 识别岗位方向
 * @param {string} position 目标岗位
 * @param {string[]} keywords 简历关键词
 * @returns {'tech'|'sales'|'media'|'common'}
 */
const detectRole = (position, keywords = []) => {
  const text = `${position || ''} ${(keywords || []).join(' ')}`
  const order = ['sales', 'media', 'tech']
  for (const role of order) {
    if (ROLE_PATTERNS[role].test(text)) return role
  }
  return 'common'
}

const QUESTION_TEMPLATES = [
  // ==================== 通用行为题（所有岗位都会出） ====================
  {
    type: '行为',
    stage: '求职动机',
    roles: ['common'],
    question: '你为什么选择「{position}」这个岗位？又为什么考虑我们，而不是其他机会？',
    keywords: ['岗位', '公司', '品牌', '喜欢', '匹配', '发展', '认同', '原因', '兴趣'],
    mustKeywords: ['岗位', '公司', '品牌', '匹配', '发展', '认同', '原因', '兴趣', '平台'],
    followUps: [
      {
        trigger: ['喜欢', '认同', '兴趣'],
        question: '为了这个岗位你做过哪些具体准备？能举一个例子说明你不是临时起意吗？',
      },
    ],
  },
  {
    type: '行为',
    stage: '自我认知',
    roles: ['common'],
    question: '你觉得自己做这个岗位最大的优势是什么？最需要补的短板又是什么？',
    keywords: ['优势', '短板', '不足', '能力', '学习', '改进', '擅长'],
    mustKeywords: ['优势', '短板', '不足', '能力', '改进', '擅长', '优点', '缺点'],
    followUps: [
      {
        trigger: ['短板', '不足'],
        question: '针对这个短板，你目前采取了哪些具体行动？现在进展到什么程度了？',
      },
    ],
  },
  {
    type: '行为',
    stage: '抗压能力',
    roles: ['common'],
    question: '你怎么看待这个岗位的压力和被拒绝？如果业务高峰期需要加班或值班，你能接受吗？',
    keywords: ['压力', '拒绝', '接受', '加班', '值班', '调整', '心态', '坚持'],
    mustKeywords: ['压力', '拒绝', '接受', '加班', '值班', '调整', '心态', '坚持', '应对'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '职业规划',
    roles: ['common'],
    question: '你的职业规划是什么？如果拿到这次机会，你希望自己收获什么？',
    keywords: ['规划', '成长', '学习', '晋升', '目标', '一年', '三年', '收获'],
    mustKeywords: ['规划', '成长', '学习', '晋升', '目标', '一年', '三年', '收获', '发展'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '收尾',
    roles: ['common'],
    question: '最后一个问题：你还有什么想问我的吗？',
    keywords: ['培训', '晋升', '团队', '考核', '节奏', '问题', '请问'],
    mustKeywords: ['培训', '晋升', '团队', '考核', '节奏', '问题', '请问', '成长', '发展'],
    followUps: [],
  },

  // ==================== 技术开发方向 ====================
  {
    type: '技术',
    stage: '开场',
    roles: ['tech'],
    question: '先用一分钟做个自我介绍，重点说说你和「{position}」这个岗位相关的经历和能力积累。',
    keywords: ['我', '专业', '实习', '项目', '经历', '学习', '技能'],
    mustKeywords: ['实习', '项目', '经历', '专业', '技能', '负责', '做过', '课程', '实践', '开发'],
    followUps: [],
  },
  {
    type: '技术',
    stage: '技术考察',
    roles: ['tech'],
    question: '围绕「{skill}」，你做过哪些具体实践？请讲清楚你负责的部分和实际用到的技能。',
    keywords: ['负责', '实践', '使用', '实现', '搭建', '优化', '做过', '学习'],
    mustKeywords: ['负责', '实践', '使用', '实现', '搭建', '优化', '做过', '开发', '完成', '运用'],
    followUps: [
      {
        trigger: ['提升', '优化', '效率', '数据'],
        question: '你刚才提到的效果提升，具体指标是多少？其中最关键的一步你是怎么做的？',
      },
    ],
  },
  {
    type: '技术',
    stage: '技术考察',
    roles: ['tech'],
    question: '在「{skill}」相关的经历里，你遇到过什么难点？当时的排查思路和最终方案是什么？',
    keywords: ['难点', '问题', '解决', '排查', '方案', '尝试', '定位'],
    mustKeywords: ['难点', '问题', '解决', '排查', '方案', '尝试', '定位', '原因', '报错'],
    followUps: [
      {
        trigger: ['最终', '解决', '方案'],
        question: '如果这个方案当时没有奏效，你的备选方案会是什么？',
      },
    ],
  },
  {
    type: '技术',
    stage: '技术考察',
    roles: ['tech'],
    question: '如果要求你入职两周内快速上手「{skill}」，你会怎么安排学习优先级？',
    keywords: ['学习', '计划', '文档', '请教', '实践', '优先级', '两周'],
    mustKeywords: ['学习', '计划', '文档', '请教', '实践', '优先级', '两周', '安排', '上手'],
    followUps: [],
  },
  {
    type: '项目',
    stage: '项目复盘',
    roles: ['tech'],
    question: '挑一个你最有代表性的项目，用 STAR 法则讲清楚：背景、你的任务、采取的行动和最终结果。',
    keywords: ['STAR', '情境', '任务', '行动', '结果', '项目', '负责', '背景'],
    mustKeywords: ['情境', '任务', '行动', '结果', '项目', '负责', '背景', '数据', '开发'],
    followUps: [
      {
        trigger: ['结果', '提升', '数据'],
        question: '这个结果里有多少是你个人贡献的？如果让你量化，你会用哪两三个指标说明？',
      },
    ],
  },
  {
    type: '项目',
    stage: '项目复盘',
    roles: ['tech'],
    question: '这个项目里你具体承担了哪些工作？团队是如何分工协作的？',
    keywords: ['负责', '分工', '团队', '协作', '沟通', '推进', '配合'],
    mustKeywords: ['负责', '分工', '团队', '协作', '沟通', '推进', '配合', '模块'],
    followUps: [],
  },
  {
    type: '项目',
    stage: '项目复盘',
    roles: ['tech'],
    question: '项目最终带来了什么可量化的结果？如果重做一次，你会在哪些环节改进？',
    keywords: ['数据', '提升', '结果', '复盘', '改进', '优化', '重做'],
    mustKeywords: ['数据', '提升', '结果', '复盘', '改进', '优化', '增长', '完成', '指标'],
    followUps: [
      {
        trigger: ['改进', '复盘'],
        question: '你从这次不足里总结了什么可复用的方法？后来有没有在别的项目里验证过？',
      },
    ],
  },
  {
    type: '项目',
    stage: '项目复盘',
    roles: ['tech'],
    question: '在项目中如果和同伴意见不一致，你会怎么处理？请举一个具体例子。',
    keywords: ['意见', '分歧', '沟通', '协调', '统一', '讨论', '说服'],
    mustKeywords: ['意见', '分歧', '沟通', '协调', '统一', '讨论', '说服', '折中'],
    followUps: [],
  },

  // ==================== 销售 / 商务方向 ====================
  {
    type: '技术',
    stage: '岗位认知',
    roles: ['sales'],
    question: '你怎么理解「{position}」这个岗位的日常工作？你认为做好它最核心的指标是什么？',
    keywords: ['客户', '业绩', '成交', '沟通', '指标', '需求', '岗位'],
    mustKeywords: ['客户', '业绩', '成交', '沟通', '指标', '需求', '转化', '订单', '拜访'],
    followUps: [],
  },
  {
    type: '技术',
    stage: '异议处理',
    roles: ['sales'],
    question: '如果客户当场提出异议或者直接拒绝，你会怎么应对？请说一下你的处理步骤。',
    keywords: ['拒绝', '异议', '应对', '沟通', '倾听', '介绍', '跟进'],
    mustKeywords: ['拒绝', '异议', '应对', '倾听', '介绍', '跟进', '沟通', '解答', '换位思考'],
    followUps: [
      {
        trigger: ['价格', '贵', '考虑'],
        question: '如果客户主要顾虑是价格，你会怎么进一步了解他的预算和真实顾虑？',
      },
    ],
  },
  {
    type: '项目',
    stage: '成交经历',
    roles: ['sales'],
    question: '讲一次你促成成交或转化的经历：客户最初是什么情况，你做了哪些动作，最后结果如何？',
    keywords: ['成交', '客户', '跟进', '动作', '结果', '需求', '推荐'],
    mustKeywords: ['成交', '客户', '跟进', '动作', '结果', '需求', '推荐', '转化', '达成'],
    followUps: [
      {
        trigger: ['结果', '提升', '数据', '增长'],
        question: '这个成交流程里，你觉得最关键的一步是什么？如果再来一次你会怎么优化？',
      },
    ],
  },
  {
    type: '项目',
    stage: '需求挖掘',
    roles: ['sales'],
    question: '你是怎么判断一个客户真正在意什么的？会通过哪些问题或观察来了解他的需求？',
    keywords: ['需求', '客户', '观察', '问题', '沟通', '判断', '预算'],
    mustKeywords: ['需求', '客户', '观察', '问题', '沟通', '判断', '预算', '痛点', '询问'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '客户跟进',
    roles: ['sales'],
    question: '遇到意向不高、或者比较难沟通的客户，你会怎么跟进？会放弃吗？',
    keywords: ['跟进', '客户', '耐心', '沟通', '回访', '坚持', '维护'],
    mustKeywords: ['跟进', '客户', '耐心', '沟通', '回访', '坚持', '维护', '联系', '培育'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '抗压能力',
    roles: ['sales'],
    question: '如果一段时间业绩不达预期，你会怎么调整状态和方法？请结合具体情况说说。',
    keywords: ['业绩', '压力', '调整', '方法', '复盘', '心态', '坚持'],
    mustKeywords: ['业绩', '压力', '调整', '方法', '复盘', '心态', '坚持', '总结', '改进'],
    followUps: [],
  },

  // ==================== 新媒体 / 运营方向 ====================
  {
    type: '技术',
    stage: '内容运营',
    roles: ['media'],
    question: '围绕「{skill}」，你做过哪些内容或运营动作？用过哪些渠道，分别承担什么作用？',
    keywords: ['内容', '运营', '渠道', '文案', '活动', '发布', '社群'],
    mustKeywords: ['内容', '运营', '渠道', '文案', '活动', '发布', '社群', '选题', '推文'],
    followUps: [
      {
        trigger: ['涨粉', '阅读', '转化', '数据'],
        question: '你提到的数据表现，具体是多少？这个结果你觉得主要靠哪些动作带来的？',
      },
    ],
  },
  {
    type: '技术',
    stage: '效果判断',
    roles: ['media'],
    question: '你怎么判断一篇内容或一场活动做得好不好？会看哪些指标，怎么用这些指标复盘？',
    keywords: ['数据', '指标', '阅读', '互动', '转化', '复盘', '效果'],
    mustKeywords: ['数据', '指标', '阅读', '互动', '转化', '复盘', '效果', '点赞', '涨粉'],
    followUps: [],
  },
  {
    type: '项目',
    stage: '内容复盘',
    roles: ['media'],
    question: '讲一个你负责过的内容或活动：目标是什么，你做了哪些执行，最后数据和复盘结论如何？',
    keywords: ['项目', '内容', '活动', '目标', '执行', '数据', '复盘'],
    mustKeywords: ['项目', '内容', '活动', '目标', '执行', '数据', '复盘', '策划', '落地'],
    followUps: [
      {
        trigger: ['数据', '提升', '增长'],
        question: '这个结果里哪些是你个人的贡献？如果重做，你会在选题或投放上怎么调整？',
      },
    ],
  },
  {
    type: '项目',
    stage: '策划落地',
    roles: ['media'],
    question: '一个选题或活动从想法到落地，你会经历哪些环节？怎么和设计、文案或其他同事配合？',
    keywords: ['选题', '策划', '落地', '配合', '团队', '流程', '执行'],
    mustKeywords: ['选题', '策划', '落地', '配合', '团队', '流程', '执行', '方案', '分工'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '数据调整',
    roles: ['media'],
    question: '如果一篇内容或一场活动数据不理想，你会怎么排查和调整？',
    keywords: ['数据', '调整', '排查', '复盘', '优化', '改进', '总结'],
    mustKeywords: ['数据', '调整', '排查', '复盘', '优化', '改进', '总结', '分析', '测试'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '协作推进',
    roles: ['media'],
    question: '请举一个你和其他部门或同学配合、共同把一件事推进完成的例子。',
    keywords: ['配合', '团队', '沟通', '推进', '协作', '分工', '完成'],
    mustKeywords: ['配合', '团队', '沟通', '推进', '协作', '分工', '完成', '对接', '协调'],
    followUps: [],
  },
]

/**
 * 根据岗位画像生成题库：召回匹配方向题 + 通用行为题
 * @param {{ position: string, keywords: string[] }} profile
 * @returns {Array} 带岗位/技能填充的题目数组
 */
const buildQuestionBank = (profile = {}) => {
  const position = profile.position || '目标岗位'
  const skills = Array.isArray(profile.keywords) && profile.keywords.length
    ? profile.keywords
    : ['岗位核心技能']
  const role = detectRole(position, profile.keywords)

  const pool = QUESTION_TEMPLATES.filter(
    (item) => item.roles.includes('common') || item.roles.includes(role),
  )

  const rankOf = (item) => {
    if (item.stage === '收尾') return 3
    if (item.stage === '开场' || item.stage === '岗位认知') return 0
    if (!item.roles.includes('common')) return 1
    return 2
  }

  return pool.map((item, index) => {
    const skill = skills[index % skills.length]
    const fill = (text) =>
      text.replaceAll('{position}', position).replaceAll('{skill}', skill)

    return {
      id: index + 1,
      type: item.type,
      stage: item.stage,
      roles: item.roles,
      stageRank: rankOf(item),
      question: fill(item.question),
      keywords: item.keywords,
      mustKeywords: item.mustKeywords || item.keywords,
      followUps: (item.followUps || []).map((f) => ({
        trigger: f.trigger,
        question: fill(f.question),
      })),
    }
  })
}

module.exports = { QUESTION_TEMPLATES, buildQuestionBank, detectRole }
