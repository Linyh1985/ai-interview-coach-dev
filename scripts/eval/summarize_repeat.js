// 汇总重复实验结果，算均值 / 标准差 / 极差
// 用法：node scripts/eval/summarize_repeat.js
// 默认统计 data/eval/bench-rep-*.json 与手工指定的历史单次结果
const path = require('path')
const fs = require('fs')

const ROOT = path.resolve(__dirname, '../..')
const dir = path.join(ROOT, 'data/eval')

const stat = (arr) => {
  if (!arr.length) return null
  const n = arr.length
  const mean = arr.reduce((a, b) => a + b, 0) / n
  const sd = n > 1 ? Math.sqrt(arr.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0
  return { n, mean, sd, min: Math.min(...arr), max: Math.max(...arr) }
}
const pct = (x) => (x * 100).toFixed(1) + '%'
const fmt = (s) => (s ? `${pct(s.mean)} ± ${(s.sd * 100).toFixed(1)}pp  [${pct(s.min)}–${pct(s.max)}]  n=${s.n}` : '无数据')

const files = fs.readdirSync(dir).filter((f) => f.startsWith('bench-rep-'))
const groups = { '脏JD 本系统': [], '脏JD 基线': [] }

for (const f of files) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
  const key = j.mode === 'system' ? '脏JD 本系统' : '脏JD 基线'
  groups[key].push({ file: f, traceRate: j.traceRate, gap: j.gapPerCase, ms: j.avgMs, withRef: j.withRef, traceable: j.traceable })
}

// 历史单次结果也纳入（同条件、同 fixtures）
const history = [
  { key: '脏JD 本系统', file: 'bench-dirty-system2-2026-12-07T09-06-30.json' },
  { key: '脏JD 基线', file: 'bench-dirty-baseline-2026-12-07T08-55-16.json' },
]
for (const h of history) {
  const p = path.join(dir, h.file)
  if (!fs.existsSync(p)) continue
  const j = JSON.parse(fs.readFileSync(p, 'utf8'))
  if (groups[h.key].some((g) => g.file === h.file)) continue
  groups[h.key].push({ file: h.file, traceRate: j.traceRate, gap: j.gapPerCase, ms: j.avgMs, withRef: j.withRef, traceable: j.traceable, history: true })
}

for (const [name, rows] of Object.entries(groups)) {
  if (!rows.length) { console.log(`\n${name}: 无数据`); continue }
  console.log(`\n===== ${name} =====`)
  rows.forEach((r) => {
    console.log(`  ${r.history ? '[历史]' : '[本轮]'} ${r.file.slice(-24)}  ${pct(r.traceRate)} (${r.traceable}/${r.withRef})  缺口 ${r.gap.toFixed(2)}  ${(r.ms / 1000).toFixed(1)}s`)
  })
  console.log(`  可回溯率  ${fmt(stat(rows.map((r) => r.traceRate)))}`)
  console.log(`  缺口题/场 ${stat(rows.map((r) => r.gap)).mean.toFixed(2)} ± ${stat(rows.map((r) => r.gap)).sd.toFixed(2)}`)
}
