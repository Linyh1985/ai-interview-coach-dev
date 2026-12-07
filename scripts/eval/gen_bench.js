/**
 * 出题环节专项评测：对比实验 + 消融实验
 * ---------------------------------------------------------------------
 * 与 run_eval.js 的区别：那个跑完整场（开考→8 轮问答→追问→报告），一轮 25–35 分钟；
 * 这个只测「出题」这一步，17 个带 JD 的用例约 4 分钟，适合反复跑对照。
 *
 * 用法：
 *   MODE=system  node scripts/eval/gen_bench.js     # 本系统
 *   MODE=baseline node scripts/eval/gen_bench.js    # 通用大模型直接出题（基线）
 *
 * 消融（叠加在 MODE=system 上）：
 *   GENQ_NO_GROUND=1  跳过「要求落回 JD 原句」
 *   GENQ_NO_SNAP=1    跳过 jdRef 原文吸附
 *   GENQ_NO_GATE=1    跳过相关性闸门
 *   GENQ_NO_GAP=1     跳过缺口题兜底
 *   LABEL=xxx         结果文件后缀，便于区分
 *
 * 指标口径：
 *   可回溯率  jdRef 非空、且能在 JD 原文里对齐上的题 / 全部题
 *   要求覆盖  有 jdRef 的题覆盖到的不同要求条数 / JD 要求总条数
 *   缺口题    平均每场 gap=true 的题数
 */

const path = require('path')
const fs = require('fs')

const ROOT = path.resolve(__dirname, '../..')
require(path.join(ROOT, 'shop-server/node_modules/dotenv')).config({
  path: path.join(ROOT, 'shop-server/.env'),
})

// FIXTURES 可指向替换样本集（如 fixtures-dirty.json），用于「脏 JD」对照实验
const FIXTURES = process.env.FIXTURES || 'fixtures.json'
const fx = require(path.join(__dirname, FIXTURES))
const { parseJd } = require(path.join(ROOT, 'shop-server/jdParser.js'))
const { generateQuestions } = require(path.join(ROOT, 'shop-server/questionGenerator.js'))
const llmClient = require(path.join(ROOT, 'shop-server/llmClient.js'))

const MODE = process.env.MODE || 'system'
const LABEL = process.env.LABEL || MODE
const ONLY = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean)

// —— 指标计算：与 jdParser 保持同一套归一化，避免两套口径打架 ——
const norm = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[，。、；：！？,.;:!?"'“”‘’（）()【】\[\]「」《》<>·—\-_/\\+&|]/g, '')

// jdRef 是否真的能回到 JD 原文：完全包含，或二字组覆盖 ≥ 0.8（容忍截断与标点差异）
function traceable(ref, rawJd) {
  const a = norm(ref)
  const b = norm(rawJd)
  if (!a || !b) return false
  if (b.includes(a)) return true
  let hit = 0
  let total = 0
  for (let i = 0; i + 2 <= a.length; i++) {
    total += 1
    if (b.includes(a.slice(i, i + 2))) hit += 1
  }
  return total > 0 && hit / total >= 0.8
}

function summarize(questions, rawJd, jdReqs) {
  const total = questions.length
  const withRef = questions.filter((q) => q.jdRef)
  const okRef = withRef.filter((q) => traceable(q.jdRef, rawJd))
  const distinct = new Set(okRef.map((q) => norm(q.jdRef).slice(0, 24))).size
  return {
    total,
    withRef: withRef.length,
    traceable: okRef.length,
    traceRate: withRef.length ? okRef.length / withRef.length : 0,
    coverageRate: jdReqs.length ? Math.min(1, distinct / jdReqs.length) : 0,
    distinctReqs: distinct,
    jdReqCount: jdReqs.length,
    gaps: questions.filter((q) => q.gap).length,
  }
}

// —— 基线：一句 prompt 让通用模型直接出题（信息给得比本系统更多，只弱在工程处理）——
async function baselineGen({ position, resume, jdRaw }) {
  const system = `你是一名资深面试官，正在为「${position}」岗位设计模拟面试。`
  const user = [
    `候选人简历：\n${String(resume || '').slice(0, 2000)}`,
    '',
    `目标岗位 JD 原文：\n${String(jdRaw || '').slice(0, 3000)}`,
    '',
    '请生成 8 道面试题，要求：',
    '1) 每题给 jdRef 字段：这道题对应 JD 里的哪一条要求，**照抄 JD 原句**（不超过 30 字），不要改写、不要合并；与 JD 无关的题填空字符串。',
    '2) 其中 2 道为缺口题：JD 明确要求、但简历里找不到对应经历，gap 填 true；其余填 false。',
    '3) 题干要具体、能直接问出口，30 字以内。',
    '只输出 JSON，不要任何解释：',
    '{"questions":[{"question":"","jdRef":"","gap":false}]}',
  ].join('\n')

  const content = await llmClient.chatCompletion(
    [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    { timeoutMs: 60000, maxTokens: 3000, scene: 'bench_baseline', temperature: 0.35 },
  )
  if (!content) return []
  let t = String(content).trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) t = fence[1].trim()
  const s = t.indexOf('{')
  const e = t.lastIndexOf('}')
  if (s === -1 || e === -1) return []
  let obj = null
  try {
    obj = JSON.parse(t.slice(s, e + 1))
  } catch (err) {
    return []
  }
  return ((obj && obj.questions) || [])
    .map((q) => ({
      question: String((q && q.question) || '').trim(),
      jdRef: String((q && q.jdRef) || '').trim(),
      gap: q && q.gap === true,
    }))
    .filter((q) => q.question.length >= 8)
    .slice(0, 8)
}

// —— 锚定准确性：判「挂得对不对」，而不只是「挂没挂」——
// 可回溯率只能证明 jdRef 能在原文里搜到；搜得到不等于这道题真在考这条要求。
// 这里用模型逐场判一次，输出真锚定 / 硬挂 的比例，作为区分度更高的指标。
async function judgeAnchors(questions, jdRaw) {
  const items = questions
    .map((q, i) => ({ i: i + 1, q: q.question, ref: q.jdRef }))
    .filter((x) => x.ref)
  if (!items.length) return { total: 0, ok: 0, rate: 0 }

  const user = [
    `JD 原文：\n${String(jdRaw || '').slice(0, 3000)}`,
    '',
    '下面是面试题，以及它声称对应的 JD 要求：',
    ...items.map((x) => `${x.i}. 题目：${x.q}\n   声称对应：${x.ref}`),
    '',
    '逐条判断：这道题是否真的在考察它声称的那条要求？',
    '判定标准：题目问的内容必须能用这条要求来解释；只是字面沾边、或者题目实际在问别的东西，都算 false。',
    '只输出 JSON，不要解释：{"result":[{"i":1,"ok":true}]}',
  ].join('\n')

  const content = await llmClient.chatCompletion(
    [
      { role: 'system', content: '你是严格的面试质量审核员，只做判断，不客套。' },
      { role: 'user', content: user },
    ],
    { timeoutMs: 40000, maxTokens: 800, scene: 'bench_judge', temperature: 0 },
  )
  if (!content) return { total: items.length, ok: 0, rate: 0, failed: true }

  let t = String(content).trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) t = fence[1].trim()
  const s = t.indexOf('{')
  const e = t.lastIndexOf('}')
  if (s === -1 || e === -1) return { total: items.length, ok: 0, rate: 0, failed: true }
  let obj = null
  try {
    obj = JSON.parse(t.slice(s, e + 1))
  } catch (err) {
    return { total: items.length, ok: 0, rate: 0, failed: true }
  }
  const list = (obj && obj.result) || []
  const ok = list.filter((x) => x && x.ok === true).length
  return { total: items.length, ok, rate: items.length ? ok / items.length : 0 }
}

async function main() {
  if (!llmClient.isLlmConfigured()) {
    console.error('模型未配置，无法评测')
    process.exit(1)
  }

  const cases = fx.cases.filter((c) => c.jd && (!ONLY.length || ONLY.includes(c.id)))
  console.log(`模式=${MODE}  标签=${LABEL}  用例=${cases.length}`)
  console.log(
    `开关: GROUND=${process.env.GENQ_NO_GROUND || 'on'} SNAP=${process.env.GENQ_NO_SNAP || 'on'} ` +
      `GATE=${process.env.GENQ_NO_GATE || 'on'} GAP=${process.env.GENQ_NO_GAP || 'on'}`,
  )
  console.log('')

  const rows = []
  for (const c of cases) {
    const resume = fx.resumes[c.resume] || ''
    const jdRaw = fx.jds[c.jd] || ''
    const t0 = Date.now()

    let questions = []
    let jdReqs = []
    if (MODE === 'baseline') {
      questions = await baselineGen({ position: c.position, resume, jdRaw })
      // 基线没有结构化要求，用 JD 分句数作为覆盖分母，保证口径可比
      jdReqs = String(jdRaw)
        .split(/[\n；;。]/)
        .map((s) => s.replace(/^\s*(?:[-*•]|\d+[.、)])\s*/, '').trim())
        .filter((s) => s.length >= 6)
    } else {
      const jd = await parseJd(jdRaw)
      const qs = await generateQuestions({
        profile: { position: c.position, keywords: [], highlights: [] },
        resumeText: resume,
        persona: c.persona || 'tech',
        count: 8,
        jd,
      })
      questions = (qs || []).map((q) => ({ question: q.question, jdRef: q.jdRef || '', gap: !!q.gap }))
      jdReqs = jd ? [...jd.must, ...jd.nice] : []
    }

    const ms = Date.now() - t0
    const s = summarize(questions, jdRaw, jdReqs)
    // 锚定准确性只在需要时判（JUDGE=1），避免六组全跑时调用量翻几倍
    const judged = process.env.JUDGE === '1' ? await judgeAnchors(questions, jdRaw) : null
    // 保留逐题明细：后续做「锚定准确性」人工/模型抽检时需要原文
    rows.push({
      id: c.id,
      ms,
      ...s,
      judged,
      detail: questions.map((q) => ({ q: q.question, ref: q.jdRef, gap: q.gap })),
    })
    console.log(
      `${c.id.padEnd(3)} 题${String(s.total).padStart(2)}  可回溯 ${s.traceable}/${s.withRef}` +
        `  覆盖 ${(s.coverageRate * 100).toFixed(0)}%  缺口 ${s.gaps}  ${(ms / 1000).toFixed(1)}s`,
    )
  }

  const agg = {
    label: LABEL,
    mode: MODE,
    switches: {
      noGround: process.env.GENQ_NO_GROUND === '1',
      noSnap: process.env.GENQ_NO_SNAP === '1',
      noGate: process.env.GENQ_NO_GATE === '1',
      noGap: process.env.GENQ_NO_GAP === '1',
    },
    cases: rows.length,
    questions: rows.reduce((a, r) => a + r.total, 0),
    withRef: rows.reduce((a, r) => a + r.withRef, 0),
    traceable: rows.reduce((a, r) => a + r.traceable, 0),
    gaps: rows.reduce((a, r) => a + r.gaps, 0),
    avgMs: Math.round(rows.reduce((a, r) => a + r.ms, 0) / (rows.length || 1)),
    rows,
  }
  agg.traceRate = agg.withRef ? agg.traceable / agg.withRef : 0
  agg.gapPerCase = rows.length ? agg.gaps / rows.length : 0

  if (process.env.JUDGE === '1') {
    const jd = rows.map((r) => r.judged).filter(Boolean)
    agg.judge = {
      total: jd.reduce((a, r) => a + r.total, 0),
      ok: jd.reduce((a, r) => a + r.ok, 0),
      failedCases: jd.filter((r) => r.failed).length,
    }
    agg.judge.rate = agg.judge.total ? agg.judge.ok / agg.judge.total : 0
  }

  const dir = path.join(ROOT, 'data/eval')
  fs.mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const out = path.join(dir, `bench-${LABEL}-${stamp}.json`)
  fs.writeFileSync(out, JSON.stringify({ ...agg, fixtures: FIXTURES }, null, 2), 'utf8')

  console.log('')
  console.log('—— 汇总 ——')
  console.log(`题目总数 ${agg.questions}，带 jdRef ${agg.withRef}，可回溯 ${agg.traceable}`)
  console.log(`可回溯率 ${(agg.traceRate * 100).toFixed(1)}%`)
  console.log(`缺口题 平均 ${agg.gapPerCase.toFixed(2)} 道/场`)
  console.log(`平均出题耗时 ${(agg.avgMs / 1000).toFixed(1)}s`)
  if (agg.judge) {
    console.log(
      `锚定准确性 ${agg.judge.ok}/${agg.judge.total} = ${(agg.judge.rate * 100).toFixed(1)}%` +
        (agg.judge.failedCases ? `（${agg.judge.failedCases} 场判定失败）` : ''),
    )
  }
  console.log(`结果已写入 ${out}`)
}

main().catch((e) => {
  console.error('评测失败:', e && e.message)
  process.exit(1)
})
