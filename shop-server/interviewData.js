/**
 * 面试题库模板（任务 1：围绕目标岗位构建技术 / 项目 / 行为三类题库）
 * ---------------------------------------------------------------------
 * 题目不写死岗位与技能，由 resumeParser 解析出的岗位画像动态填充：
 *   {position} → 目标岗位
 *   {skill}    → 简历中命中的技能关键词
 *
 * 每道题结构：
 *   id        题目编号
 *   type      题型：技术 / 项目 / 行为
 *   stage     面试阶段
 *   question  提问话术
 *   keywords  命中任意一个即视为回答完毕，进入下一题
 *   followUps 动态追问：命中 trigger 时不进入下一题，而是就地追问一次
 */

const QUESTION_TEMPLATES = [
  {
    type: '技术',
    stage: '开场',
    question:
      '先用一分钟做个自我介绍，重点说说你和「{position}」这个岗位相关的经历和能力积累。',
    keywords: ['我', '专业', '实习', '项目', '经历', '学习', '大家好'],
    followUps: [],
  },
  {
    type: '技术',
    stage: '技术考察',
    question:
      '围绕「{skill}」，你做过哪些具体实践？请讲清楚你负责的部分和实际用到的技能。',
    keywords: ['负责', '实践', '使用', '实现', '搭建', '优化', '做过', '学习'],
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
    question:
      '在「{skill}」相关的经历里，你遇到过什么难点？当时的排查思路和最终方案是什么？',
    keywords: ['难点', '问题', '解决', '排查', '方案', '尝试', '定位'],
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
    question:
      '如果要求你入职两周内快速上手「{skill}」，你会怎么安排学习优先级？',
    keywords: ['学习', '计划', '文档', '请教', '实践', '优先级', '两周'],
    followUps: [],
  },
  {
    type: '项目',
    stage: '项目复盘',
    question:
      '挑一个你最有代表性的项目，用 STAR 法则讲清楚：背景、你的任务、采取的行动和最终结果。',
    keywords: ['STAR', '情境', '任务', '行动', '结果', '项目', '负责', '背景'],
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
    question: '这个项目里你具体承担了哪些工作？团队是如何分工协作的？',
    keywords: ['负责', '分工', '团队', '协作', '沟通', '推进', '配合'],
    followUps: [],
  },
  {
    type: '项目',
    stage: '项目复盘',
    question:
      '项目最终带来了什么可量化的结果？如果重做一次，你会在哪些环节改进？',
    keywords: ['数据', '提升', '结果', '复盘', '改进', '优化', '重做'],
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
    question: '在项目中如果和同伴意见不一致，你会怎么处理？请举一个具体例子。',
    keywords: ['意见', '分歧', '沟通', '协调', '统一', '讨论', '说服'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '求职动机',
    question:
      '你为什么选择「{position}」这个岗位？又为什么选择我们公司，而不是其他公司？',
    keywords: ['岗位', '公司', '品牌', '喜欢', '匹配', '发展', '认同'],
    followUps: [
      {
        trigger: ['喜欢', '认同'],
        question: '为了这个岗位你做过哪些具体准备？能举一个例子说明你不是临时起意吗？',
      },
    ],
  },
  {
    type: '行为',
    stage: '自我认知',
    question: '你觉得自己做这个岗位最大的优势是什么？最需要补的短板又是什么？',
    keywords: ['优势', '短板', '不足', '能力', '学习', '改进', '擅长'],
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
    question:
      '你怎么看待这个岗位的压力和被拒绝？如果周末或业务高峰期需要值班，你能接受吗？',
    keywords: ['压力', '拒绝', '接受', '加班', '值班', '调整', '心态', '坚持'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '职业规划',
    question: '你的职业规划是什么？如果拿到这次机会，你希望自己收获什么？',
    keywords: ['规划', '成长', '学习', '晋升', '目标', '一年', '三年', '收获'],
    followUps: [],
  },
  {
    type: '行为',
    stage: '收尾',
    question: '最后一个问题：你还有什么想问我的吗？',
    keywords: ['培训', '晋升', '团队', '考核', '节奏', '问题', '请问'],
    followUps: [],
  },
]

/**
 * 根据岗位画像生成题库
 * @param {{ position: string, keywords: string[] }} profile
 * @returns {Array} 带岗位/技能填充的题目数组
 */
const buildQuestionBank = (profile = {}) => {
  const position = profile.position || '目标岗位'
  const skills = Array.isArray(profile.keywords) && profile.keywords.length
    ? profile.keywords
    : ['岗位核心技能']

  return QUESTION_TEMPLATES.map((item, index) => {
    const skill = skills[index % skills.length]
    const fill = (text) =>
      text.replaceAll('{position}', position).replaceAll('{skill}', skill)

    return {
      id: index + 1,
      type: item.type,
      stage: item.stage,
      question: fill(item.question),
      keywords: item.keywords,
      followUps: (item.followUps || []).map((f) => ({
        trigger: f.trigger,
        question: fill(f.question),
      })),
    }
  })
}

module.exports = { QUESTION_TEMPLATES, buildQuestionBank }
