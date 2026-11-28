/**
 * 简历解析器（任务 1：解析用户简历生成岗位画像）
 * ---------------------------------------------------------------------
 * 纯本地规则解析，不调用大模型：
 *   1. 从简历文本中匹配技能词典，得到技能关键词
 *   2. 抽取带数字/动作的结果型句子作为亮点
 *   3. 输出岗位画像 { position, keywords, highlights, summary }
 */

// 技能词典：命中即视为简历中的能力关键词
const SKILL_DICT = [
  // 技术类
  'Vue', 'React', 'JavaScript', 'TypeScript', 'HTML', 'CSS', 'Node.js',
  'Webpack', 'Vite', 'Java', 'Spring', 'MySQL', 'Redis', 'Python', 'Docker',
  'Git', 'SQL', 'Linux', '机器学习', '深度学习', 'NLP', '大模型', 'PyTorch',
  // 业务 / 销售类
  '销售', '客户', '门店', '成交', '陈列', '端架', '活动', '谈判', '复盘',
  '沟通', '社群', '直播', '运营', '转化', '渠道', '课程', '家长', '教育',
  // 通用软技能
  '项目管理', '数据分析', '团队协作', '组织', '统筹', '文案',
]

// 岗位画像的兜底关键词：简历里没有任何命中时按岗位类型给一组
const POSITION_FALLBACK = {
  销售: ['客户沟通', '需求挖掘', '目标达成', '门店运营'],
  零售: ['客户接待', '产品讲解', '销售转化', '门店运营'],
  前端: ['Vue', 'JavaScript', '组件化', '接口联调'],
  后端: ['Node.js', '数据库', '接口设计', '系统设计'],
  算法: ['Python', '机器学习', '数据处理', '模型评估'],
  课程顾问: ['课程咨询', '家长沟通', '转化跟进', '教育行业'],
}

// 判定为「结果型」句子的特征词
const RESULT_WORDS = ['负责', '主导', '提升', '增长', '完成', '获得', '达成', '优化', '搭建']

const splitSentences = (text) =>
  String(text)
    .split(/[。；;！!？?\n]/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 6)

/**
 * 解析简历，生成岗位画像
 * @param {string} position 目标岗位
 * @param {string} resume 简历简述
 * @returns {{ position: string, keywords: string[], highlights: string[], summary: string }}
 */
const parseResume = (position, resume) => {
  const targetPosition = (position || '目标岗位').trim()
  const text = String(resume || '')

  // 1. 技能关键词：词典命中 + 岗位兜底
  const matched = SKILL_DICT.filter((skill) =>
    text.toLowerCase().includes(skill.toLowerCase()),
  )
  // 去重误报：若某个技能是另一个已命中技能的子串（如命中 JavaScript 时 Java 属误报），则移除
  const deduped = matched.filter(
    (skill) =>
      !matched.some(
        (other) =>
          other !== skill && other.toLowerCase().includes(skill.toLowerCase()),
      ),
  )
  const fallbackKey =
    Object.keys(POSITION_FALLBACK).find((key) => targetPosition.includes(key)) || ''
  const fallback = POSITION_FALLBACK[fallbackKey] || ['学习能力', '沟通表达', '执行落地']
  const keywords = [...new Set([...deduped, ...fallback])].slice(0, 7)

  // 2. 亮点句：含数字、百分比或结果型动词的句子
  const highlights = splitSentences(text)
    .filter((s) => /\d/.test(s) || RESULT_WORDS.some((w) => s.includes(w)))
    .slice(0, 3)

  // 3. 画像摘要
  const summary = `目标岗位「${targetPosition}」，简历中识别到 ${deduped.length} 个技能关键词${
    deduped.length ? `（${deduped.join('、')}）` : ''
  }，可提炼 ${highlights.length} 条结果型经历。建议重点准备技术基础、项目细节与求职动机三类问题。`

  return {
    position: targetPosition,
    keywords,
    highlights,
    summary,
  }
}

module.exports = { parseResume, SKILL_DICT }
