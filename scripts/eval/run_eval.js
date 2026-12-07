// 离线评测 runner：同一套 fixtures 跑一遍，产出可对比的指标与报告
// 用法：node scripts/eval/run_eval.js            （全量 21 条，约 15-25 分钟）
//       $env:LIMIT='3'; node scripts/eval/run_eval.js  （只跑前 3 条，验证 harness）
//       $env:PORT='3000' 可改后端端口
const fs = require('fs')
const path = require('path')

const BASE = `http://localhost:${process.env.PORT || 3000}/api`
const FIX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures.json'), 'utf8'))
const LIMIT = Number(process.env.LIMIT || 0)
const ONLY = (process.env.ONLY || '').split(',').map((s) => s.trim()).filter(Boolean)
const MAX_ROUNDS = Number(process.env.MAX_ROUNDS || 22)
const cases = (ONLY.length ? FIX.cases.filter((c) => ONLY.includes(c.id)) : FIX.cases).slice(0, LIMIT > 0 ? LIMIT : 999)
const OUT_DIR = path.join(__dirname, '..', '..', 'data', 'eval')
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

const norm = (s) => String(s || '').toLowerCase().replace(/[\s，。、；：？！,.;:?!'"“”‘’（）()【】\[\]\-—_/\\]/g, '')

// 归一化后取连续窗口匹配，容忍改标点、少抄虚词
function found(haystack, needle, win = 10) {
  const h = norm(haystack)
  const n = norm(needle)
  if (!n) return false
  if (h.includes(n)) return true
  if (n.length < win) return h.includes(n)
  for (let i = 0; i + win <= n.length; i += Math.max(1, Math.floor(win / 2))) {
    if (h.includes(n.slice(i, i + win))) return true
  }
  return false
}

function bigrams(s) {
  const t = norm(s)
  const set = new Set()
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2))
  return set
}
function overlapRatio(answer, reply) {
  const a = bigrams(answer)
  if (!a.size) return null
  const r = bigrams(reply)
  let hit = 0
  a.forEach((g) => { if (r.has(g)) hit++ })
  return hit / a.size
}
function jaccard(listA, listB) {
  const A = new Set(listA.map(norm))
  const B = new Set(listB.map(norm))
  let inter = 0
  A.forEach((x) => { if (B.has(x)) inter++ })
  return { jaccard: inter / Math.max(1, new Set([...A, ...B]).size), same: inter }
}

async function post(p, body, token) {
  const res = await fetch(BASE + p, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let data
  try { data = JSON.parse(text) } catch (e) { data = { raw: text } }
  if (!res.ok) {
    const err = new Error(`${p} ${res.status} ${text.slice(0, 160)}`)
    err.status = res.status
    throw err
  }
  return data
}

async function withRetry(fn, label) {
  let lastErr
  for (let i = 0; i < 2; i++) {
    try { return await fn() } catch (e) {
      lastErr = e
      const retriable = !e.status || e.status >= 500 || e.status === 429
      if (!retriable) break
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)))
    }
  }
  throw new Error(`${label}: ${lastErr.message}`)
}

function pct(arr, p) {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  // 先探活
  try {
    const r = await fetch(BASE + '/sessions')
    if (r.status !== 401) throw new Error('unexpected ' + r.status)
  } catch (e) {
    console.error('后端没起来或路由不对：' + BASE + ' -> ' + e.message)
    console.error('先把后端起起来：cd shop-server; node server.js')
    process.exit(1)
  }

  const results = []
  for (let ci = 0; ci < cases.length; ci++) {
    const c = cases[ci]
    const jdText = c.jd ? FIX.jds[c.jd] : ''
    const resumeText = FIX.resumes[c.resume]
    const pool = FIX.answers[c.answers]
    const rec = { id: c.id, tags: c.tags, startMs: null, genSource: '', total: null, jdParsed: false, jdRole: '', must: 0, nice: 0, gapCount: 0, jdRefTotal: 0, jdRefOk: 0, rounds: [], reportMs: null, reviewsMs: null, verdict: '', matchSummary: null, items: 0, evidenceOk: 0, evidenceBad: 0, questions: [], error: null }
    const t0 = Date.now()
    try {
      const u = 'ev' + c.id.toLowerCase() + Date.now().toString().slice(-6)
      const reg = await withRetry(() => post('/auth/register', { username: u, password: 'Test123456' }), '注册')
      const token = reg.token

      const tStart = Date.now()
      const start = await withRetry(() => post('/interview/start', {
        position: c.position, resume: resumeText, jd: jdText || undefined, persona: c.persona, mode: c.mode,
      }, token), '开考')
      rec.startMs = Date.now() - tStart
      rec.genSource = start.genSource
      rec.total = start.total
      rec.jdParsed = Boolean(start.jd)
      rec.jdRole = start.jd ? start.jd.role : ''
      rec.must = start.jd && start.jd.must ? start.jd.must.length : 0
      rec.nice = start.jd && start.jd.nice ? start.jd.nice.length : 0

      // retrieved 含全部题、preview 是其中 3 条，按题干去重后再统计，避免缺口题被数两遍
      const uniq = new Map()
      ;[...(start.retrieved || []), ...(start.preview || [])].forEach((q) => {
        if (q && q.question && !uniq.has(q.question)) uniq.set(q.question, q)
      })
      const all = [...uniq.values()]
      rec.questions = all.map((q) => q.question)
      rec.gapList = all.filter((q) => q.gap).map((q) => q.question)
      rec.jdRefList = all.filter((q) => q.jdRef).map((q) => ({ ref: q.jdRef, ok: found(jdText, q.jdRef) }))
      rec.gapCount = rec.gapList.length
      all.forEach((q) => {
        if (!q.jdRef) return
        rec.jdRefTotal++
        if (found(jdText, q.jdRef)) rec.jdRefOk++
      })

      let finished = false
      let prevIndex = -1
      for (let i = 0; i < MAX_ROUNDS && !finished; i++) {
        const answer = pool[i % pool.length]
        const tChat = Date.now()
        const r = await withRetry(() => post('/chat', { sessionId: start.sessionId, message: answer }, token), `第${i + 1}轮`)
        const ms = Date.now() - tChat
        const reply = String(r.reply || '')
        // index 没往前走 = 本轮是追问（与前端判断口径一致）；抛下一题的轮次不消耗模型，不能算进追问耗时
        const isFollowUp = r.index === prevIndex && !r.finished
        rec.rounds.push({
          i: r.index, ms, finished: Boolean(r.finished), followUp: isFollowUp, llm: Boolean(r.llmUsed),
          replyLen: reply.length,
          asked: reply.includes('？') || reply.includes('?'),
          overlap: isFollowUp ? overlapRatio(answer, reply) : null,
        })
        prevIndex = r.index
        finished = Boolean(r.finished)
      }
      rec.finished = finished

      if (finished) {
        const tRep = Date.now()
        const report = await withRetry(() => post('/report', { sessionId: start.sessionId }, token), '报告')
        rec.reportMs = Date.now() - tRep
        const jm = report.jobMatch
        if (jm) {
          rec.verdict = jm.verdict || ''
          rec.matchSummary = jm.summary || null
          const items = jm.items || []
          rec.items = items.length
          items.forEach((it) => {
            if (!it.evidence) return
            if (found(resumeText, it.evidence)) rec.evidenceOk++
            else rec.evidenceBad++
          })
        }
        const tRev = Date.now()
        const rv = await withRetry(() => post('/report/reviews', { sessionId: start.sessionId }, token), '复盘')
        rec.reviewsMs = Date.now() - tRev
        rec.reviews = (rv.reviews || []).length
      }
    } catch (e) {
      rec.error = e.message
    }
    rec.totalMs = Date.now() - t0
    results.push(rec)
    const flag = rec.error ? '✗' : (rec.finished ? '✓' : '…')
    console.log(`[${ci + 1}/${cases.length}] ${flag} ${rec.id}  开考${rec.startMs ?? '-'}ms 题${rec.total ?? '-'} 缺口${rec.gapCount} 缺口题/判定${rec.verdict || '-'}  ${rec.error ? '错误：' + rec.error.slice(0, 80) : ''}`)
  }

  // 聚合
  const ok = results.filter((r) => !r.error && r.finished)
  const fail = results.filter((r) => r.error)
  const unfinished = results.filter((r) => !r.error && !r.finished)
  const sum = (arr) => arr.reduce((a, b) => a + b, 0)
  const avg = (arr) => (arr.length ? sum(arr) / arr.length : null)
  const rd = (n) => (n === null || n === undefined ? null : Math.round(n))

  const agg = {
    finishedAt: new Date().toISOString(),
    cases: results.length,
    finished: ok.length,
    unfinished: unfinished.length,
    errors: fail.length,
    startMs: { avg: rd(avg(ok.map((r) => r.startMs))), p50: pct(ok.map((r) => r.startMs), 50), p90: pct(ok.map((r) => r.startMs), 90), max: Math.max(...ok.map((r) => r.startMs)) },
    reportMs: { avg: rd(avg(ok.filter((r) => r.reportMs).map((r) => r.reportMs))), p50: pct(ok.filter((r) => r.reportMs).map((r) => r.reportMs), 50) },
    reviewsMs: { avg: rd(avg(ok.filter((r) => r.reviewsMs).map((r) => r.reviewsMs))) },
    genSource: ok.reduce((m, r) => { m[r.genSource] = (m[r.genSource] || 0) + 1; return m }, {}),
    gap: { avg: rd(avg(ok.filter((r) => r.jdParsed).map((r) => r.gapCount))), exact2: ok.filter((r) => r.jdParsed && r.gapCount === 2).length, withJd: ok.filter((r) => r.jdParsed).length },
    jdRef: { total: sum(ok.map((r) => r.jdRefTotal)), ok: sum(ok.map((r) => r.jdRefOk)), questions: sum(ok.filter((r) => r.jdParsed).map((r) => r.questions.length)) },
    evidence: { total: sum(ok.map((r) => r.evidenceOk + r.evidenceBad)), ok: sum(ok.map((r) => r.evidenceOk)), bad: sum(ok.map((r) => r.evidenceBad)) },
    followUp: {
      rounds: sum(ok.map((r) => r.rounds.filter((x) => x.followUp).length)),
      perSession: rd(avg(ok.map((r) => r.rounds.filter((x) => x.followUp).length))),
      llmRate: (() => {
        const fu = ok.flatMap((r) => r.rounds.filter((x) => x.followUp))
        return fu.length ? avg(fu.map((x) => (x.llm ? 1 : 0))) : null
      })(),
      askedRate: (() => {
        const fu = ok.flatMap((r) => r.rounds.filter((x) => x.followUp))
        return fu.length ? avg(fu.map((x) => (x.asked ? 1 : 0))) : null
      })(),
      overlapAvg: (() => {
        const v = ok.flatMap((r) => r.rounds.filter((x) => x.followUp).map((x) => x.overlap)).filter((x) => x !== null)
        return v.length ? avg(v) : null
      })(),
    },
    followUpMs: {
      avg: (() => { const v = ok.flatMap((r) => r.rounds.filter((x) => x.followUp).map((x) => x.ms)); return v.length ? rd(avg(v)) : null })(),
      p90: (() => { const v = ok.flatMap((r) => r.rounds.filter((x) => x.followUp).map((x) => x.ms)); return v.length ? pct(v, 90) : null })(),
    },
    nextMs: { avg: rd(avg(ok.flatMap((r) => r.rounds.filter((x) => !x.followUp && !x.finished).map((x) => x.ms)))) },
  }

  const s1 = results.find((r) => r.id === 'S1')
  const s2 = results.find((r) => r.id === 'S2')
  if (s1 && s2 && s1.questions.length && s2.questions.length) {
    const j = jaccard(s1.questions, s2.questions)
    agg.stability = { sameQuestions: j.same, jaccard: Number(j.jaccard.toFixed(2)) }
  }

  fs.writeFileSync(path.join(OUT_DIR, `result-${stamp}.json`), JSON.stringify({ agg, results }, null, 2), 'utf8')
  fs.writeFileSync(path.join(OUT_DIR, `latest.json`), JSON.stringify({ agg, results }, null, 2), 'utf8')

  // Markdown 报告
  const pctText = (a, b) => (b ? Math.round((a / b) * 100) + '%' : '—')
  const lines = []
  lines.push(`# 离线评测报告（${stamp.replace('T', ' ')}）`)
  lines.push('')
  lines.push(`- 用例 **${agg.cases}** 条：完成 ${agg.finished}，未完成 ${agg.unfinished}，报错 ${agg.errors}`)
  lines.push(`- 开考耗时：平均 ${agg.startMs.avg}ms，P50 ${agg.startMs.p50}ms，P90 ${agg.startMs.p90}ms，最慢 ${agg.startMs.max}ms`)
  lines.push(`- 报告生成：平均 ${agg.reportMs.avg}ms（P50 ${agg.reportMs.p50}）；逐题复盘：平均 ${agg.reviewsMs.avg}ms`)
  lines.push(`- 追问轮次：平均每场 ${agg.followUp.perSession} 次，占全部作答轮 ${pctText(agg.followUp.rounds, agg.followUp.rounds + (ok.length * 8 - agg.followUp.rounds))}；其中走模型 ${agg.followUp.llmRate === null ? '—' : Math.round(agg.followUp.llmRate * 100) + '%'}`)
  lines.push(`- 追问耗时：平均 ${agg.followUpMs.avg ?? '—'}ms，P90 ${agg.followUpMs.p90 ?? '—'}ms（抛下一题不调模型，平均 ${agg.nextMs.avg}ms，不计入）`)
  lines.push(`- 出题来源：${JSON.stringify(agg.genSource)}`)
  lines.push(`- 缺口题（有 JD 的 ${agg.gap.withJd} 场）：平均 ${agg.gap.avg} 道，恰好 2 道的 ${agg.gap.exact2} 场`)
  lines.push(`- jdRef 可回溯：${agg.jdRef.ok}/${agg.jdRef.total}（${pctText(agg.jdRef.ok, agg.jdRef.total)}）；带 jdRef 的题占 JD 场次全部题的 ${pctText(agg.jdRef.total, agg.jdRef.questions)}（${agg.jdRef.total}/${agg.jdRef.questions}）`)
  lines.push(`- 匹配度证据可回溯：${agg.evidence.ok}/${agg.evidence.total}（${pctText(agg.evidence.ok, agg.evidence.total)}），**找不到原文（疑似编造/改写过度）${agg.evidence.bad} 条**`)
  lines.push(`- 追问带问号比例：${agg.followUp.askedRate === null ? '—' : Math.round(agg.followUp.askedRate * 100) + '%'}；追问复用了上一答原词的比例（词面重合度）：${agg.followUp.overlapAvg === null ? '—' : Math.round(agg.followUp.overlapAvg * 100) + '%'}`)
  if (agg.stability) lines.push(`- 稳定性（同输入两次）：题面完全相同 ${agg.stability.sameQuestions} 道，Jaccard ${agg.stability.jaccard}`)
  lines.push('')
  lines.push('## 逐条结果')
  lines.push('')
  lines.push('| 用例 | 标签 | 开考ms | 题数 | 缺口题 | 判定 | 证据可回溯 | 追问轮次 | 结果 |')
  lines.push('|---|---|---|---|---|---|---|---|---|')
  results.forEach((r) => {
    const ev = r.evidenceOk + r.evidenceBad ? `${r.evidenceOk}/${r.evidenceOk + r.evidenceBad}` : '—'
    lines.push(`| ${r.id} | ${r.tags.join('·')} | ${r.startMs ?? '—'} | ${r.total ?? '—'} | ${r.gapCount} | ${r.verdict || '—'} | ${ev} | ${r.rounds.filter((x) => x.followUp).length}/${r.rounds.length} | ${r.error ? '报错' : r.finished ? '完成' : '未完成'} |`)
  })
  const bad = results.filter((r) => r.evidenceBad > 0)
  if (bad.length) {
    lines.push('')
    lines.push('## 需要人工看的样例')
    bad.forEach((r) => lines.push(`- ${r.id}：${r.evidenceBad} 条证据在简历原文里定位不到，打开 result-${stamp}.json 看 items`))
  }
  if (fail.length) {
    lines.push('')
    lines.push('## 报错用例')
    fail.forEach((r) => lines.push(`- ${r.id}：${r.error}`))
  }
  fs.writeFileSync(path.join(OUT_DIR, `report-${stamp}.md`), lines.join('\n'), 'utf8')

  console.log('')
  console.log(`完成 ${agg.finished}/${agg.cases}，报错 ${agg.errors}`)
  console.log(`报告：${path.join(OUT_DIR, `report-${stamp}.md`)}`)
})().catch((e) => { console.error('评测失败：' + e.message); process.exit(1) })
