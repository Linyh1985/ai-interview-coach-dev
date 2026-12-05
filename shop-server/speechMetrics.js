// ----------------------------------------------------------------------
// 语音表达指标：语速、停顿次数、平均停顿时长、填充词密度
//
// 设计约定：
// 1. 纯函数，不依赖数据库与网络，便于单独回归测试
// 2. 算分方式与四个既有维度保持一致：从基准分出发按命中项加减，再夹到 0-100，
//    全程规则计算，模型不参与改分，同一份数据必然算出同一个分数
// 3. 数据缺失（文字作答、录制时长异常）时返回 valid=false，调用方据此决定
//    是否展示第五维，而不是给一个假分数
//
// 指标来源说明：
// 转写文本提供字数与填充词；音频时长提供语速分母；停顿只能来自客户端在
// 识别过程中记录的静默间隔（后端拿不到逐词时间戳），因此 pauses/pauseSec
// 由前端上报，缺省按 0 处理。
// ----------------------------------------------------------------------

const FILLER_CHARS = /[嗯呃额唔啊]/g

// 理想语速区间（字/分钟）：中文口语在 180-260 之间听感自然
const SPEED_MIN = 180
const SPEED_MAX = 260

// 单次静默超过该阈值才计入一次停顿（秒），低于阈值的换气不计
const PAUSE_THRESHOLD_SEC = 1.5

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

// 语速加减分：自然区间满分，偏慢小幅扣分，明显过快扣分更多
const speedDelta = (speed) => {
  if (speed >= SPEED_MIN && speed <= SPEED_MAX) return 12
  if (speed >= 150 && speed < SPEED_MIN) return 6
  if (speed > SPEED_MAX && speed <= 300) return 6
  if (speed > 300 && speed <= 340) return 0
  if (speed > 340) return -8
  if (speed >= 110) return -4
  return -10
}

// 每分钟停顿次数加减分：越少越连贯
const pauseDelta = (pausePerMin) => {
  if (pausePerMin <= 1) return 12
  if (pausePerMin <= 2) return 8
  if (pausePerMin <= 3) return 4
  if (pausePerMin <= 5) return 0
  return -6
}

// 平均停顿时长加减分：2 秒内的停顿属正常换气
const pauseLenDelta = (avgPauseSec) => {
  if (!avgPauseSec || avgPauseSec <= 2) return 8
  if (avgPauseSec <= 3) return 4
  if (avgPauseSec <= 5) return 0
  return -5
}

// 填充词密度加减分：3% 是口头禅开始干扰听感的分界
const fillerDelta = (density) => {
  if (density <= 1) return 10
  if (density <= 3) return 5
  if (density <= 6) return 0
  if (density <= 10) return -6
  return -12
}

/**
 * 计算一条作答的语音表达指标
 * @param {object} input
 * @param {string} input.text        转写文本
 * @param {number} input.durationSec 录音时长（秒）
 * @param {number} [input.pauses]    停顿次数，缺省 0
 * @param {number} [input.pauseSec]  停顿累计时长（秒），缺省 0
 * @param {number} [input.fillers]   前端已统计的填充词个数，缺省由文本重新统计
 * @returns {object} 指标与得分；数据不足时 valid=false
 */
const computeSpeechMetrics = (input = {}) => {
  const text = typeof input.text === 'string' ? input.text : ''
  const chars = text.replace(/\s/g, '').length
  const durationSec = Number(input.durationSec) || 0

  // 字数或时长缺失时无法折算语速，直接判为不可用
  if (!chars || !durationSec) {
    return {
      valid: false,
      reason: !chars ? 'no_text' : 'no_duration',
      chars,
      durationSec,
    }
  }

  const pauses = Math.max(0, Math.round(Number(input.pauses) || 0))
  const pauseSec = Math.max(0, Number(input.pauseSec) || 0)
  const fillers =
    input.fillers === undefined || input.fillers === null
      ? (text.match(FILLER_CHARS) || []).length
      : Math.max(0, Math.round(Number(input.fillers)))

  const minutes = durationSec / 60
  const speed = Math.round(chars / minutes)
  const pausePerMin = Number((pauses / minutes).toFixed(1))
  const avgPauseSec = pauses ? Number((pauseSec / pauses).toFixed(1)) : 0
  const fillerDensity = Number(((fillers / chars) * 100).toFixed(1))

  // 基准分 58，四个指标各自加减后夹到 0-100
  const BASE = 58
  const delta = {
    speed: speedDelta(speed),
    pause: pauseDelta(pausePerMin),
    pauseLen: pauseLenDelta(avgPauseSec),
    filler: fillerDelta(fillerDensity),
  }
  const score = clamp(BASE + delta.speed + delta.pause + delta.pauseLen + delta.filler, 0, 100)

  const notes = []
  if (speed > 340) notes.push(`语速 ${speed} 字/分明显偏快，重音和句读容易被吞掉`)
  else if (speed > SPEED_MAX) notes.push(`语速 ${speed} 字/分略快，可以适当留出停顿`)
  else if (speed < 110) notes.push(`语速 ${speed} 字/分过慢，听感接近边想边说`)
  else if (speed < SPEED_MIN) notes.push(`语速 ${speed} 字/分偏慢，表达节奏偏拖`)
  else notes.push('语速处在自然区间')

  if (pausePerMin > 3) notes.push(`每分钟出现 ${pausePerMin} 次明显停顿`)
  if (avgPauseSec > 3) notes.push(`平均停顿 ${avgPauseSec} 秒，思考痕迹偏重`)
  if (fillerDensity > 3) notes.push(`填充词占比 ${fillerDensity}%，口头禅偏多`)

  return {
    valid: true,
    chars,
    durationSec: Math.round(durationSec),
    speed,
    pauseCount: pauses,
    pausePerMin,
    pauseSec: Math.round(pauseSec),
    avgPauseSec,
    fillers,
    fillerDensity,
    delta,
    score,
    notes,
  }
}

/**
 * 汇总一场面试的表达流畅度：只统计有效语音作答
 * @param {Array} items 每条作答的语音指标
 * @returns {object|null} 无有效样本时返回 null
 */
const summarizeSpeech = (items = []) => {
  const valid = items.filter((it) => it && it.valid)
  if (!valid.length) return null

  const avg = (key) =>
    Number((valid.reduce((sum, it) => sum + (Number(it[key]) || 0), 0) / valid.length).toFixed(1))

  return {
    sample: valid.length,
    score: Math.round(valid.reduce((sum, it) => sum + it.score, 0) / valid.length),
    speed: Math.round(avg('speed')),
    pausePerMin: avg('pausePerMin'),
    avgPauseSec: avg('avgPauseSec'),
    fillerDensity: avg('fillerDensity'),
  }
}

module.exports = {
  computeSpeechMetrics,
  summarizeSpeech,
  PAUSE_THRESHOLD_SEC,
  SPEED_MIN,
  SPEED_MAX,
}