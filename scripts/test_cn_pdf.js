// 中文样例 PDF 上传抽取复验
const fs = require('fs')
const BASE = 'http://127.0.0.1:3000/api'
const PDF = __dirname + '/../data/sample_cn_resume.pdf'

async function main() {
  const stamp = Date.now()
  const username = `cn_pdf_${stamp}`

  // 注册拿 token
  let res = await fetch(BASE + '/auth/register', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password: '123456' }),
  })
  const reg = await res.json()
  if (!reg.token) throw new Error('注册失败：' + JSON.stringify(reg))
  const token = reg.token

  const buffer = fs.readFileSync(PDF)
  const form = new FormData()
  form.append('file', new Blob([buffer], { type: 'application/pdf' }), 'sample_cn_resume.pdf')

  res = await fetch(BASE + '/resume/parse-pdf', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  })
  const data = await res.json()
  console.log('HTTP', res.status)
  console.log('filename:', data.filename)
  console.log('chars:', data.chars)
  console.log('---- 抽取文本 ----')
  console.log(data.text)
  console.log('------------------')

  let pass = 0, fail = 0
  const ok = (cond, name) => { if (cond) { pass++; console.log(`  [PASS] ${name}`) } else { fail++; console.log(`  [FAIL] ${name}`) } }

  ok(res.status === 200, '上传解析返回 200')
  ok(!!data.text, '返回抽取文本')
  ok(data.chars === (data.text || '').length, 'chars 与文本长度一致')
  ;['前端开发实习生', 'Vue', '组件', '沟通表达'].forEach((kw) =>
    ok((data.text || '').includes(kw), `中文关键词命中：${kw}`),
  )
  ok(!/--\s*\d+\s+of\s+\d+\s*--/.test(data.text || ''), '无页码标记残留')
  ok(!/\n{3,}/.test(data.text || ''), '无连续多空行')

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => { console.error('异常：', e); process.exit(1) })
