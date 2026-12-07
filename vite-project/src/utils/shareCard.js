// 报告分享图：纯 Canvas 手绘，不引第三方库（含 750×1000 竖版卡片）
// 只放进已经脱敏的结论，不含简历原文，避免把个人信息发出去
const W = 750
const H = 1000
const FONT = '600 34px "PingFang SC","Microsoft YaHei",sans-serif'
const FONT_SM = '400 24px "PingFang SC","Microsoft YaHei",sans-serif'
const FONT_BIG = '700 76px "PingFang SC","Microsoft YaHei",sans-serif'
const FONT_TITLE = '700 40px "PingFang SC","Microsoft YaHei",sans-serif'

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function wrapText(ctx, text, x, y, maxWidth, lineHeight, maxLines = 2) {
  const chars = String(text || '').split('')
  let line = ''
  let lines = 0
  for (let i = 0; i < chars.length; i++) {
    const test = line + chars[i]
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, y + lines * lineHeight)
      line = chars[i]
      lines++
      if (lines >= maxLines - 1) {
        // 最后一行：剩余内容省略
        let rest = chars.slice(i).join('')
        while (ctx.measureText(rest + '…').width > maxWidth && rest.length > 1) rest = rest.slice(0, -1)
        ctx.fillText(rest + (i < chars.length - 1 ? '…' : ''), x, y + lines * lineHeight)
        return
      }
    } else {
      line = test
    }
  }
  if (line) ctx.fillText(line, x, y + lines * lineHeight)
}

export function drawShareCard({ position = '模拟面试', scores = [], verdict = '', reqMet = 0, reqTotal = 0, summary = '', answered = 0, questions = 0 }) {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')

  // 背景
  ctx.fillStyle = '#f5f7fb'
  ctx.fillRect(0, 0, W, H)

  // 顶部渐变
  const grad = ctx.createLinearGradient(0, 0, W, 320)
  grad.addColorStop(0, '#1989fa')
  grad.addColorStop(1, '#5aa9ff')
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, 300)

  ctx.fillStyle = 'rgba(255,255,255,0.86)'
  ctx.font = FONT_SM
  ctx.fillText('AI 模拟面试教练 · 单场评估', 60, 88)

  ctx.fillStyle = '#ffffff'
  ctx.font = FONT_TITLE
  wrapText(ctx, position, 60, 156, W - 120, 52, 2)

  ctx.fillStyle = 'rgba(255,255,255,0.9)'
  ctx.font = FONT_SM
  ctx.fillText(questions ? `本场 ${answered || 0} / ${questions} 题` : '本场模拟面试', 60, 250)

  // 白色内容卡
  ctx.fillStyle = '#ffffff'
  roundRect(ctx, 40, 270, W - 80, H - 330, 28)
  ctx.fill()

  // 四维分数（没有分数时不摆 0 分，避免误导）
  const hasScores = scores.length > 0
  const avg = hasScores ? Math.round(scores.reduce((a, b) => a + (Number(b.score) || 0), 0) / scores.length) : 0
  if (hasScores) {
    ctx.fillStyle = '#1989fa'
    ctx.font = FONT_BIG
    ctx.fillText(String(avg || '--'), 60, 400)
    ctx.fillStyle = '#969799'
    ctx.font = FONT_SM
    ctx.fillText('综合评分 / 100', 62, 440)
  } else {
    ctx.fillStyle = '#969799'
    ctx.font = FONT
    ctx.fillText('本场未生成评分', 60, 400)
  }

  // 分项
  let y = 500
  scores.slice(0, 4).forEach((s) => {
    ctx.fillStyle = '#323233'
    ctx.font = FONT_SM
    ctx.fillText(s.name, 60, y)
    // 进度条
    const barX = 220
    const barW = W - 80 - 220 - 60
    ctx.fillStyle = '#ebedf0'
    roundRect(ctx, barX, y - 16, barW, 16, 8)
    ctx.fill()
    ctx.fillStyle = '#1989fa'
    roundRect(ctx, barX, y - 16, Math.max(8, (barW * Math.min(100, Number(s.score) || 0)) / 100), 16, 8)
    ctx.fill()
    ctx.fillStyle = '#646566'
    ctx.font = '700 24px "PingFang SC","Microsoft YaHei",sans-serif'
    ctx.fillText(String(s.score ?? '-'), W - 120, y)
    y += 62
  })

  // 岗位匹配度（颜色按结论走，别一律绿）
  if (verdict) {
    y += 10
    const tone = verdict === '匹配度较高' ? { bg: '#f2fbf4', fg: '#07c160' }
      : verdict === '暂不匹配' ? { bg: '#fff1f0', fg: '#ee0a24' }
        : { bg: '#fff7e8', fg: '#ff8f1f' }
    ctx.fillStyle = tone.bg
    roundRect(ctx, 56, y - 34, W - 152, 78, 16)
    ctx.fill()
    ctx.fillStyle = tone.fg
    ctx.font = FONT
    ctx.fillText(verdict, 76, y + 16)
    const vw = ctx.measureText(verdict).width
    if (reqTotal) {
      ctx.fillStyle = '#646566'
      ctx.font = FONT_SM
      ctx.fillText(`硬性要求 ${reqMet}/${reqTotal} 项满足`, 76 + vw + 28, y + 14)
    }
    y += 84
  }

  // 一句总结（最多两行，给底部标识留位置）
  if (summary) {
    ctx.fillStyle = '#646566'
    ctx.font = FONT_SM
    wrapText(ctx, summary, 60, y + 36, W - 120, 36, 2)
  }

  // 底部标识
  ctx.fillStyle = '#c8c9cc'
  ctx.font = '400 22px "PingFang SC","Microsoft YaHei",sans-serif'
  ctx.fillText('由 AI 模拟面试教练生成 · 仅供个人复盘', 60, H - 40)

  return canvas.toDataURL('image/png')
}
