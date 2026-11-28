// 走后端封装层 generateReply 的真实调用实测（三场景）；null 表示降级，属预期兜底
require('./_env')
const llmClient = require('../shop-server/llmClient')

async function main() {
  console.log('配置状态：', JSON.stringify(llmClient.status()))
  const profile = {
    position: '前端开发实习生',
    keywords: ['Vue', 'JavaScript', '组件', '接口'],
    highlights: ['Vue 列表组件开发'],
  }
  const base = {
    profile,
    question: '请介绍一个你用 Vue 开发过的前端组件，说说你的实现思路。',
    userAnswer: '我做过一个列表组件，调用后端接口拿到数据，用 v-for 渲染出来，加上 loading 状态。',
    history: [
      { role: 'user', content: '先做个自我介绍吧。' },
      { role: 'ai', content: '你好，今天模拟前端岗位面试，请回答下面的问题。' },
    ],
  }

  for (const scene of ['followUp', 'comment', 'suggestion']) {
    const out = await llmClient.generateReply({ ...base, scene })
    console.log(`\n[${scene}] ${out ? '✅ 生成成功' : '⚠️ 降级为 null（规则兜底）'}`)
    if (out) console.log(out)
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
