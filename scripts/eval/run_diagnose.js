/**
 * 简历诊断回归脚本
 * 用法：node scripts/eval/run_diagnose.js [casesFile]
 * 输出每个用例的四维分数与断言结果；有断言失败时进程退出码为 1（可挂 CI）。
 * 断言只约束「应该被看出来的特征」，不锁死分数，规则微调不会全红。
 */

const fs = require('fs')
const path = require('path')
const { diagnoseResume } = require('../../shop-server/resumeDiagnosis.js')

const file = process.argv[2] || path.join(__dirname, 'diagnose_cases.json')
const data = JSON.parse(fs.readFileSync(file, 'utf8'))
const cases = data.cases || []

const DIM_LABEL = {
  completeness: '完整度',
  quantification: '量化',
  coverage: '覆盖',
  clarity: '清晰',
}

function check(expect, result) {
  const fails = []
  const byKey = Object.fromEntries(result.dimensions.map((d) => [d.key, d]))
  const cmp = (name, val, min, max) => {
    if (typeof min === 'number' && val < min) fails.push(`${name} ${val} < ${min}`)
    if (typeof max === 'number' && val > max) fails.push(`${name} ${val} > ${max}`)
  }
  cmp('total', result.total, expect.totalMin, expect.totalMax)
  for (const [key, dim] of Object.entries(byKey)) {
    cmp(key, dim.score, expect[`${key}Min`], expect[`${key}Max`])
  }
  if (expect.coverageEvidenceContains) {
    const ev = byKey.coverage.evidence.join(' ')
    if (!ev.includes(expect.coverageEvidenceContains)) {
      fails.push(`coverage 证据里没有「${expect.coverageEvidenceContains}」`)
    }
  }
  if (typeof expect.clicheEvidenceCountMin === 'number') {
    const n = byKey.clarity.evidence.filter((e) => e.includes('空话')).length
    if (n < expect.clicheEvidenceCountMin) fails.push(`空话证据 ${n} 条 < ${expect.clicheEvidenceCountMin}`)
  }
  return fails
}

let failed = 0
for (const c of cases) {
  const result = diagnoseResume({
    resumeText: c.resumeText,
    jd: c.jd || null,
    position: c.position || '',
    positionSkills: c.positionSkills || [],
  })
  const fails = check(c.expect || {}, result)
  const dims = result.dimensions
    .map((d) => `${DIM_LABEL[d.key] || d.label} ${String(d.score).padStart(3)}`)
    .join(' | ')
  const flag = fails.length ? 'FAIL' : ' ok '
  console.log(`[${flag}] ${c.id.padEnd(18)} total ${String(result.total).padStart(3)}  ${dims}`)
  for (const f of fails) console.log(`        - ${f}`)
  if (fails.length) failed += 1
}

console.log(`\n${cases.length} 个用例，失败 ${failed} 个`)
process.exit(failed ? 1 : 0)
