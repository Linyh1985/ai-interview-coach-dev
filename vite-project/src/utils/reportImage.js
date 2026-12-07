// 报告长图：纯 Canvas 手绘，不引第三方库。
// 为什么不用 html2canvas 截图：手机端截图会糊（DPR 不一致），遇到跨域字体还会整张空白；
// 报告本来就是结构化文字，自己排版更清晰、体积更小，也不增加依赖。
// 用法：drawReportLongImage(data) → dataURL（PNG）

const W = 750 // 设计稿宽度，与分享图 750×1000 保持同一套视觉
const M = 40 // 页面左右边距
const CP = 32 // 卡片内边距
const RADIUS = 24

const FAMILY =
  '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif'
const font = (size, weight = '400') => `${weight} ${size}px ${FAMILY}`

const C = {
  bg: '#f5f7fb',
  card: '#ffffff',
  ink: '#1f2329',
  body: '#4e5969',
  sub: '#86909c',
  hair: '#eef0f4',
  brand: '#1989fa',
  brandBg: '#e8f3ff',
  green: '#00b42a',
  greenBg: '#e8ffea',
  orange: '#ff7d00',
  orangeBg: '#fff7e8',
  red: '#f53f3f',
  redBg: '#ffece8',
}

function rr(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

// 按宽度折行；maxLines 之后的内容用省略号收尾
// 中文排版规则：句读不能出现在行首，遇到就退回上一行（哪怕略微超宽，也比孤字成行好看）
const NO_START = new Set(['，', '。', '、', '；', '：', '？', '！', '）', '」', '』', '】', '…', '·'])
function wrap(ctx, text, maxW, f, maxLines = 999) {
  ctx.font = f
  const src = String(text == null ? '' : text)
  const chars = src.split('')
  const lines = []
  let line = ''
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]
    if (ch === '\n') {
      lines.push(line)
      line = ''
      if (lines.length >= maxLines) break
      continue
    }
    const test = line + ch
    if (ctx.measureText(test).width > maxW && line) {
      if (NO_START.has(ch)) {
        lines.push(line + ch)
        line = ''
      } else {
        lines.push(line)
        line = ch
      }
      if (lines.length >= maxLines - 1) {
        let rest = chars.slice(i + 1).join('').replace(/\n/g, ' ')
        while (ctx.measureText(rest + '…').width > maxW && rest.length > 1) rest = rest.slice(0, -1)
        lines.push(rest + (rest ? '…' : ''))
        return lines
      }
    } else {
      line = test
    }
  }
  if (line) lines.push(line)
  return lines.length ? lines : ['']
}

function textBlock(ctx, lines, x, y, lh, color, f) {
  ctx.font = f
  ctx.fillStyle = color
  lines.forEach((ln, i) => ctx.fillText(ln, x, y + i * lh))
}

function toneOf(level) {
  if (level === '满足') return { fg: C.green, bg: C.greenBg }
  if (level === '部分满足') return { fg: C.orange, bg: C.orangeBg }
  return { fg: C.red, bg: C.redBg }
}

// 两遍绘制：先在探针画布上跑一遍量出总高，再按真实高度建画布画一遍。
// 同一个函数、同一套字体，两次结果必然一致，不会出现裁切。
function build(ctx, paint, d) {
  ctx.textBaseline = 'top'
  const innerW = W - M * 2 - CP * 2
  let y = 0

  const now = new Date()
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
    now.getDate(),
  ).padStart(2, '0')}`
  const answered = Number(d.answered) || 0
  const total = Number(d.total) || 0
  const meta = [`已回答 ${answered} / ${total} 题`, d.finished ? '已完成' : '未完成', dateStr]

  // ==================== 头部 ====================
  const titleLines = wrap(ctx, d.position || '模拟面试', W - M * 2, font(42, '700'), 2)
  const titleTop = 110
  const metaTop = titleTop + titleLines.length * 58 + 22
  const headH = metaTop + 36 + 34

  if (paint) {
    const g = ctx.createLinearGradient(0, 0, W, headH)
    g.addColorStop(0, C.brand)
    g.addColorStop(1, '#5aa9ff')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, headH)

    ctx.font = font(22)
    ctx.fillStyle = 'rgba(255,255,255,0.86)'
    ctx.fillText(d.brand || '模拟面试评估报告', M, 56)

    textBlock(ctx, titleLines, M, titleTop, 58, '#ffffff', font(42, '700'))

    ctx.font = font(22)
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fillText(meta.join(' · '), M, metaTop)
  }
  y = headH + 24

  const card = (top, h) => {
    if (!paint) return
    ctx.fillStyle = C.card
    rr(ctx, M, top, W - M * 2, h, RADIUS)
    ctx.fill()
  }

  const sectionTitle = (top, text) => {
    if (!paint) return
    ctx.font = font(28, '700')
    ctx.fillStyle = C.ink
    ctx.fillText(text, M + CP, top)
  }

  // ==================== 综合评分 ====================
  const scores = Array.isArray(d.scores) ? d.scores.slice(0, 6) : []
  {
    const hasScore = scores.length > 0
    const avg = hasScore
      ? Math.round(scores.reduce((a, b) => a + (Number(b.score) || 0), 0) / scores.length)
      : null
    const h = CP * 2 + 40 + 12 + (hasScore ? 112 : 56) + scores.length * 64

    card(y, h)
    sectionTitle(y + CP, '综合评分')

    let cy = y + CP + 40 + 12
    if (hasScore) {
      if (paint) {
        ctx.font = font(88, '700')
        ctx.fillStyle = C.brand
        ctx.fillText(String(avg), M + CP, cy - 14)
        const nw = ctx.measureText(String(avg)).width
        ctx.font = font(24)
        ctx.fillStyle = C.sub
        ctx.fillText('/ 100', M + CP + nw + 12, cy + 44)
      }
      cy += 112
    } else {
      if (paint) {
        ctx.font = font(26)
        ctx.fillStyle = C.sub
        ctx.fillText('本场未生成评分', M + CP, cy + 8)
      }
      cy += 56
    }

    scores.forEach((s) => {
      const name = String(s.name || '')
      const val = Number(s.score) || 0
      if (paint) {
        ctx.font = font(24)
        ctx.fillStyle = C.body
        ctx.fillText(name, M + CP, cy)

        ctx.font = font(24, '700')
        ctx.fillStyle = C.ink
        const vw = ctx.measureText(String(val)).width
        ctx.fillText(String(val), W - M - CP - vw, cy)

        const barY = cy + 34
        const barW = W - M * 2 - CP * 2
        ctx.fillStyle = C.hair
        rr(ctx, M + CP, barY, barW, 12, 6)
        ctx.fill()
        ctx.fillStyle = val >= 85 ? C.green : val >= 70 ? C.brand : C.orange
        rr(ctx, M + CP, barY, Math.max(12, (barW * Math.min(100, val)) / 100), 12, 6)
        ctx.fill()
      }
      cy += 64
    })
    y += h + 20
  }

  // ==================== 岗位匹配度 ====================
  const jm = d.jobMatch
  if (jm && jm.verdict) {
    const items = (jm.items || []).slice(0, 6)
    const prep = items.map((it) => {
      const req = wrap(ctx, it.requirement || '', innerW - 8, font(24), 3)
      const ev = it.evidence
        ? wrap(ctx, `简历依据：${it.evidence}`, innerW - 8, font(22), 2)
        : []
      return { it, req, ev }
    })
    const verdictTone =
      jm.verdict === '匹配度较高' ? toneOf('满足') : jm.verdict === '暂不匹配' ? toneOf('缺失') : toneOf('部分满足')
    const subText = `硬性要求 ${jm.summary?.met ?? 0} / ${jm.summary?.total ?? 0} 项满足${
      jm.summary?.missing ? ` · ${jm.summary.missing} 项未体现` : ''
    }`

    const h =
      CP * 2 +
      40 +
      12 +
      44 +
      34 +
      prep.reduce((a, p) => a + 30 + 6 + p.req.length * 36 + (p.ev.length ? 6 + p.ev.length * 32 : 0) + 22, 0)

    card(y, h)
    sectionTitle(y + CP, '岗位匹配度')

    let cy = y + CP + 40 + 12
    if (paint) {
      ctx.font = font(26, '600')
      const vw = ctx.measureText(jm.verdict).width
      ctx.fillStyle = verdictTone.bg
      rr(ctx, M + CP, cy, vw + 32, 44, 12)
      ctx.fill()
      ctx.fillStyle = verdictTone.fg
      ctx.fillText(jm.verdict, M + CP + 16, cy + 8)
      ctx.font = font(22)
      ctx.fillStyle = C.sub
      ctx.fillText(subText, M + CP + vw + 44, cy + 12)
    }
    cy += 44 + 34

    prep.forEach(({ it, req, ev }) => {
      if (paint) {
        const tone = toneOf(it.level)
        // 先画「必须 / 加分」标签，再画结论，读起来是「必须 · 满足」
        let x0 = M + CP
        if (it.tag) {
          ctx.font = font(20, '600')
          const tw = ctx.measureText(it.tag).width
          ctx.fillStyle = it.tag === '必须' ? C.redBg : C.brandBg
          rr(ctx, x0, cy - 1, tw + 16, 28, 8)
          ctx.fill()
          ctx.fillStyle = it.tag === '必须' ? C.red : C.brand
          ctx.fillText(it.tag, x0 + 8, cy + 4)
          x0 += tw + 16 + 10
        }
        ctx.font = font(24, '600')
        ctx.fillStyle = tone.fg
        ctx.fillText(it.level || '', x0, cy)
      }
      cy += 30 + 6
      textBlock(ctx, req, M + CP, cy, 36, C.ink, font(24))
      cy += req.length * 36
      if (ev.length) {
        cy += 6
        textBlock(ctx, ev, M + CP, cy, 32, C.sub, font(22))
        cy += ev.length * 32
      }
      cy += 22
    })
    y += h + 20
  }

  // ==================== 总评 ====================
  {
    const sum = String(d.summary || '').trim()
    const lines = sum ? wrap(ctx, sum, innerW, font(24), 14) : []
    const h = CP * 2 + 40 + 12 + (lines.length ? lines.length * 40 : 40)
    card(y, h)
    sectionTitle(y + CP, '总评')
    if (lines.length) {
      textBlock(ctx, lines, M + CP, y + CP + 40 + 12, 40, C.body, font(24))
    } else if (paint) {
      ctx.font = font(24)
      ctx.fillStyle = C.sub
      ctx.fillText('本场未生成总评', M + CP, y + CP + 40 + 12)
    }
    y += h + 20
  }

  // ==================== 行为分析 ====================
  const bh = d.behavior
  if (bh && (bh.think != null || bh.speed != null)) {
    const commentLines = d.behaviorComment
      ? wrap(ctx, d.behaviorComment, innerW - 24, font(22), 6)
      : []
    const h = CP * 2 + 40 + 12 + 2 * 48 + (commentLines.length ? 16 + commentLines.length * 34 + 20 : 0)
    card(y, h)
    sectionTitle(y + CP, '作答行为')

    let cy = y + CP + 40 + 12
    const rows = [
      ['平均思考时长', bh.think == null ? '--' : `${bh.think} 秒`, '建议 2 - 15 秒'],
      ['平均语速', bh.speed == null ? '--' : `${bh.speed} 字/分`, '建议 150 - 260 字/分'],
    ]
    rows.forEach(([k, v, hint]) => {
      if (paint) {
        ctx.font = font(24)
        ctx.fillStyle = C.body
        ctx.fillText(k, M + CP, cy + 4)
        ctx.font = font(26, '700')
        ctx.fillStyle = C.ink
        ctx.fillText(v, M + CP + 176, cy)
        ctx.font = font(22)
        ctx.fillStyle = C.sub
        ctx.fillText(hint, M + CP + 176 + 150, cy + 6)
      }
      cy += 48
    })
    if (commentLines.length) {
      cy += 16
      if (paint) {
        ctx.fillStyle = '#f7f8fa'
        rr(ctx, M + CP, cy - 12, innerW, commentLines.length * 34 + 24, 12)
        ctx.fill()
      }
      textBlock(ctx, commentLines, M + CP + 16, cy, 34, C.body, font(22))
    }
    y += h + 20
  }

  // ==================== 列表型板块（弱点 / 计划） ====================
  const listSection = (title, list, maxItems) => {
    const items = (list || []).slice(0, maxItems)
    if (!items.length) return
    const prep = items.map((it) => ({
      head: wrap(ctx, it.title || '', innerW - 12, font(26, '600'), 2),
      body: wrap(ctx, it.detail || '', innerW - 12, font(24), 8),
    }))
    const h =
      CP * 2 + 40 + 8 + prep.reduce((a, p) => a + p.head.length * 38 + 6 + p.body.length * 38 + 20, 0)
    card(y, h)
    sectionTitle(y + CP, title)
    let cy = y + CP + 40 + 8
    prep.forEach(({ head, body }, i) => {
      if (paint) {
        ctx.font = font(26, '600')
        ctx.fillStyle = C.ink
        ctx.fillText(`${i + 1}.`, M + CP, cy)
      }
      const x = M + CP + 30
      textBlock(ctx, head, x, cy, 38, C.ink, font(26, '600'))
      cy += head.length * 38 + 6
      textBlock(ctx, body, x, cy, 38, C.body, font(24))
      cy += body.length * 38 + 20
    })
    y += h + 20
  }
  listSection('弱点分析', d.weaknesses, 8)
  listSection('针对性练习计划', d.plan, 8)

  // ==================== 逐题复盘 ====================
  const reviews = Array.isArray(d.reviews) ? d.reviews.slice(0, 10) : []
  if (reviews.length) {
    const prep = reviews.map((r) => ({
      q: wrap(ctx, r.question || '', innerW - 60, font(25, '600'), 3),
      ref: (r.ref || []).slice(0, 4).map((t) => wrap(ctx, t, innerW - 40, font(23), 3)),
      missed: (r.missed || []).slice(0, 4).map((t) => wrap(ctx, t, innerW - 40, font(23), 3)),
    }))
    const h =
      CP * 2 +
      40 +
      8 +
      prep.reduce((a, p) => {
        const refH = p.ref.length ? 34 + p.ref.reduce((s, l) => s + l.length * 34 + 8, 0) : 0
        const misH = p.missed.length ? 34 + p.missed.reduce((s, l) => s + l.length * 34 + 8, 0) : 0
        return a + 30 + p.q.length * 36 + 10 + refH + misH + 26
      }, 0)
    card(y, h)
    sectionTitle(y + CP, '逐题复盘')
    let cy = y + CP + 40 + 8
    prep.forEach((p, i) => {
      if (paint) {
        ctx.font = font(22, '700')
        const badge = `Q${reviews[i].i ?? i + 1}`
        const bw = ctx.measureText(badge).width
        ctx.fillStyle = C.brandBg
        rr(ctx, M + CP, cy - 2, bw + 20, 30, 8)
        ctx.fill()
        ctx.fillStyle = C.brand
        ctx.fillText(badge, M + CP + 10, cy + 4)
      }
      const qx = M + CP + 60
      textBlock(ctx, p.q, qx, cy, 36, C.ink, font(25, '600'))
      cy += Math.max(30, p.q.length * 36) + 10

      const label = (t, color, bg) => {
        if (!paint) return
        ctx.font = font(20, '600')
        const lw = ctx.measureText(t).width
        ctx.fillStyle = bg
        rr(ctx, M + CP, cy, lw + 16, 26, 6)
        ctx.fill()
        ctx.fillStyle = color
        ctx.fillText(t, M + CP + 8, cy + 5)
      }

      if (p.ref.length) {
        label('参考答法', C.green, C.greenBg)
        cy += 34
        p.ref.forEach((lines) => {
          if (paint) {
            ctx.font = font(23)
            ctx.fillStyle = C.green
            ctx.fillText('·', M + CP + 8, cy)
          }
          textBlock(ctx, lines, M + CP + 28, cy, 34, C.body, font(23))
          cy += lines.length * 34 + 8
        })
      }
      if (p.missed.length) {
        label('遗漏要点', C.red, C.redBg)
        cy += 34
        p.missed.forEach((lines) => {
          if (paint) {
            ctx.font = font(23)
            ctx.fillStyle = C.red
            ctx.fillText('·', M + CP + 8, cy)
          }
          textBlock(ctx, lines, M + CP + 28, cy, 34, C.body, font(23))
          cy += lines.length * 34 + 8
        })
      }
      cy += 26
    })
    y += h + 20
  }

  // ==================== 底部署名 ====================
  const footH = 96
  if (paint) {
    ctx.font = font(22)
    ctx.fillStyle = '#a9aeb8'
    const sig = `${d.brand || '面试有据'} · 仅供个人复盘`
    const sw = ctx.measureText(sig).width
    ctx.fillText(sig, (W - sw) / 2, y + 24)
    ctx.font = font(20)
    ctx.fillStyle = '#c8c9cc'
    const dt = `生成于 ${dateStr}`
    const dw = ctx.measureText(dt).width
    ctx.fillText(dt, (W - dw) / 2, y + 56)
  }
  y += footH

  return y
}

export function drawReportLongImage(data = {}) {
  const probe = document.createElement('canvas').getContext('2d')
  if (!probe) throw new Error('当前浏览器不支持 Canvas')

  const totalH = Math.ceil(build(probe, false, data))
  if (!totalH || totalH < 400) throw new Error('报告内容为空，暂无可导出的图')

  // 超长图按 16383 上限反推缩放，避免部分安卓机型画布超限后导出空白
  const maxSide = 16000
  const scale = Math.max(1, Math.min(2, maxSide / totalH))

  const canvas = document.createElement('canvas')
  canvas.width = Math.round(W * scale)
  canvas.height = Math.round(totalH * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('当前浏览器不支持 Canvas')
  ctx.scale(scale, scale)
  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, W, totalH)
  build(ctx, true, data)

  return canvas.toDataURL('image/png')
}
