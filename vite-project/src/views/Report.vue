<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import * as echarts from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { RadarComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import { fetchReport, fetchReportReviews, getSessionDetail } from '../utils/ai'
import { drawShareCard } from '../utils/shareCard'
import { drawReportLongImage } from '../utils/reportImage'
import { showToast } from 'vant'

// 按需引入：只打包雷达图需要的模块，避免整包 echarts（约 1MB）
echarts.use([RadarChart, RadarComponent, TooltipComponent, CanvasRenderer])

const router = useRouter()
const route = useRoute()

// 历史回看：/report?sid=xxx；无 sid 时走「本场报告」逻辑
const sid = route.query.sid ? String(route.query.sid) : ''
const isHistory = Boolean(sid)

const report = ref(null)
const loading = ref(true)
const errorText = ref('')
const chartRef = ref(null)
let chart = null

// 历史回看：优先用后端返回的 total/answered 口径；缺失时再按问答记录推导，排除追问消息
const buildHistoryReport = (detail) => {
  const messages = detail.messages || []
  const answered =
    detail.answered != null
      ? detail.answered
      : messages.filter((m) => m.role === 'user').length
  const total =
    detail.total != null
      ? detail.total
      : Math.max(messages.filter((m) => m.role === 'ai' && !m.isFollowUp).length, answered)
  const scores = Array.isArray(detail.scores) ? detail.scores : []
  // speech 兜底：顶层字段缺失时从第五维明细里取，兼容加字段之前生成的历史场次
  const speechDim = scores.find((s) => s && s.name === '表达流畅度')
  return {
    position: detail.position || '本场面试',
    summary: detail.summary || '本场面试暂未生成总结。',
    scores,
    speech: detail.speech || (speechDim && speechDim.speech) || null,
    weaknesses: detail.weaknesses || [],
    plan: detail.plan || [],
    comparison: detail.comparison || null,
    answered,
    total,
    finished: !!detail.finished,
    reviews: Array.isArray(detail.reviews) ? detail.reviews : [],
    // 阶段五：历史场次同样带岗位匹配度（贴了 JD 的场次才有）
    jobMatch: detail.jobMatch || null,
    messages,
  }
}

const renderChart = () => {
  if (!chartRef.value || !report.value) return
  if (!report.value.scores.length) return
  if (chart) {
    chart.dispose()
    chart = null
  }
  chart = echarts.init(chartRef.value)
  chart.setOption({
    color: ['#1989fa'],
    tooltip: {},
    radar: {
      indicator: report.value.scores.map((item) => ({ name: item.name, max: 100 })),
      radius: '65%',
      splitNumber: 4,
      axisName: { color: '#646566', fontSize: 12 },
      splitLine: { lineStyle: { color: '#e5e8ef' } },
      splitArea: { areaStyle: { color: ['#fff', '#f7f8fa'] } },
      axisLine: { lineStyle: { color: '#e5e8ef' } },
    },
    series: [
      {
        type: 'radar',
        symbolSize: 6,
        lineStyle: { width: 2 },
        areaStyle: { opacity: 0.25 },
        data: [
          {
            name: '能力得分',
            value: report.value.scores.map((item) => item.score),
          },
        ],
      },
    ],
  })
}

// ----------------------------------------------------------------------
// 第四阶段 4.2：逐题复盘（参考答法 + 遗漏要点）
// 与总分报告分开请求：模型逐题生成要十几秒，先让分数和雷达图出来
// ----------------------------------------------------------------------
const reviewList = ref([])
const reviewsLoading = ref(false)
const reviewsError = ref('')

const loadReviews = async (sessionId) => {
  if (!sessionId) return
  reviewsLoading.value = true
  reviewsError.value = ''
  try {
    const data = await fetchReportReviews(sessionId)
    reviewList.value = Array.isArray(data.reviews) ? data.reviews : []
    if (!reviewList.value.length) {
      reviewsError.value = '参考答法暂未生成，稍后重新打开报告可再试一次'
    }
  } catch (error) {
    reviewsError.value = '参考答法生成超时或失败，稍后重新打开报告可再试一次'
  } finally {
    reviewsLoading.value = false
  }
}

const loadReport = async () => {
  const sessionId = sid || localStorage.getItem('interview_session_id')
  if (!sessionId) {
    errorText.value = '还没有面试记录，请先完成一次模拟面试'
    loading.value = false
    return
  }
  try {
    report.value = sid
      ? buildHistoryReport(await getSessionDetail(sid))
      : await fetchReport(sessionId)
    // 先关闭 loading 让图表容器真正挂载，再初始化 echarts
    loading.value = false
    await nextTick()
    renderChart()
    // 逐题复盘单独拉取：模型逐题写参考答法要十几秒，不能拖住总分报告先出来
    if (sid) {
      reviewList.value = Array.isArray(report.value.reviews) ? report.value.reviews : []
    } else if (report.value.finished) {
      loadReviews(sessionId)
    }
  } catch (error) {
    errorText.value = error.message || '报告加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

const goBack = () => router.push(isHistory ? '/history' : '/')

const handleResize = () => {
  if (chart) chart.resize()
}

// ----------------------------------------------------------------------
// 多模态行为分析：读取本场面试（同一 sessionId）的作答指标
//   think → 面试官提问到开口的秒数
//   speed → 语音作答的字/分钟
// ----------------------------------------------------------------------
const behavior = ref({ think: null, speed: null, count: 0 })

const loadBehavior = () => {
  // 历史回看不读取本场 localStorage 指标
  if (isHistory) return
  const raw = JSON.parse(localStorage.getItem('interview_metrics') || 'null')
  const sessionId = localStorage.getItem('interview_session_id')
  if (!raw || raw.sessionId !== sessionId || !Array.isArray(raw.items) || !raw.items.length) {
    return
  }

  const thinks = raw.items
    .map((item) => item.think)
    .filter((v) => typeof v === 'number' && v > 0)
  const speeds = raw.items
    .map((item) => item.speed)
    .filter((v) => typeof v === 'number' && v > 0)
  const avg = (list) =>
    list.length ? Math.round(list.reduce((sum, v) => sum + v, 0) / list.length) : null

  behavior.value = { think: avg(thinks), speed: avg(speeds), count: raw.items.length }
}

// 进度条：思考时长以 30 秒为满格，语速以 300 字/分为满格
const thinkPercent = computed(() =>
  behavior.value.think == null ? 0 : Math.min(100, Math.round((behavior.value.think / 30) * 100)),
)
const speedPercent = computed(() =>
  behavior.value.speed == null ? 0 : Math.min(100, Math.round((behavior.value.speed / 300) * 100)),
)

// 根据行为指标生成一句 AI 点评
const behaviorComment = computed(() => {
  const { think, speed, count } = behavior.value
  if (!count || (think == null && speed == null)) {
    return '本场未采集到语音作答数据，下次打开麦克风作答可获得更完整的行为分析。'
  }

  const parts = []

  if (speed != null) {
    if (speed > 260) parts.push('你的语速较快，建议放慢节奏，让表达更清晰')
    else if (speed < 150) parts.push('你的语速偏慢，可以适当提高节奏，避免让面试官长时间等待')
    else parts.push('语速适中，表达节奏比较自然')
  }

  if (think != null) {
    if (think > 15) parts.push('思考时间偏长，建议先给结论再补充细节')
    else if (think < 2) parts.push('反应很快，但建议先组织好结构再作答')
    else parts.push('思考时长处在合理区间，节奏把控不错')
  }

  return `${parts.join('；')}。`
})

// ----------------------------------------------------------------------
// 导出：手机端 window.print() 经常静默失败（微信内置浏览器直接禁掉打印），
// 所以给出两条路——PDF 预览（能打印就存 PDF），失败就退到长图（一定能存相册）。
// ----------------------------------------------------------------------
const isWechat = () => /MicroMessenger/i.test(navigator.userAgent || '')
const isMobile = () => /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')

const exportSheet = ref(false)
const exportActions = [
  {
    name: 'PDF 报告（打印 / 另存为 PDF）',
    subname: '在打印窗口里选「存储为 PDF」',
    key: 'pdf',
  },
  {
    name: '长图（保存到相册）',
    subname: '整份报告拼成一张竖图，微信里也能存',
    key: 'image',
  },
]

const exportReport = () => {
  exportSheet.value = true
}

const onExportSelect = (action) => {
  exportSheet.value = false
  if (!action || !action.key) return
  if (action.key === 'pdf') exportPdf()
  else exportLongImage()
}

const exportPdf = () => {
  // 微信内置浏览器没有打印能力，点了也只会静默无反应，提前说清楚
  if (isWechat()) {
    showToast('微信内无法打印，请点右上角「在浏览器打开」，或改用长图')
    return
  }
  if (isMobile()) showToast('在弹出的打印窗口里选「存储为 PDF」')
  window.print()
}

// 长图：纯 Canvas 现画，不依赖第三方截图库，导出即 PNG
const longImg = ref('')
const longImgOpen = ref(false)
const buildingImg = ref(false)

const buildLongImage = () => {
  const r = report.value || {}
  return drawReportLongImage({
    brand: '模拟面试评估报告',
    position: r.position,
    answered: r.answered,
    total: r.total,
    finished: r.finished,
    summary: r.summary,
    scores: r.scores || [],
    jobMatch: jobMatch.value,
    weaknesses: r.weaknesses || [],
    plan: r.plan || [],
    reviews: reviewList.value || [],
    behavior: behavior.value,
    behaviorComment: behaviorComment.value,
  })
}

const exportLongImage = async () => {
  if (buildingImg.value) return
  buildingImg.value = true
  showToast({ message: '正在生成长图…', duration: 1200 })
  try {
    // 让 toast 先渲染出来，再同步画图，避免界面像卡住
    await new Promise((resolve) => setTimeout(resolve, 30))
    longImg.value = buildLongImage()
    longImgOpen.value = true
  } catch (e) {
    showToast(e && e.message ? e.message : '长图生成失败，请稍后重试')
  } finally {
    buildingImg.value = false
  }
}

// 保存：桌面/安卓走 a[download]；iOS Safari 会忽略 download，降级为长按保存
const downloadImage = () => {
  if (!longImg.value) return
  try {
    const a = document.createElement('a')
    a.href = longImg.value
    a.download = `面试报告-${Date.now()}.png`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    showToast('已保存，可到相册或下载目录查看')
  } catch (e) {
    showToast('保存失败，请长按图片手动保存')
  }
}

// ----------------------------------------------------------------------
// 跨场次对比：有历史场次时展示各维度本场 vs 上场及差值；首场/历史回看无此数据
const comparison = computed(() => (report.value && report.value.comparison) || null)

// ----------------------------------------------------------------------
// 阶段五 5.3：岗位匹配度。只有贴了 JD 的场次后端才返回 jobMatch
// ----------------------------------------------------------------------
const jobMatch = computed(() => (report.value && report.value.jobMatch) || null)

const levelClass = (level) => {
  if (level === '满足') return 'level-met'
  if (level === '部分满足') return 'level-partial'
  return 'level-missing'
}

const verdictClass = computed(() => {
  const v = jobMatch.value && jobMatch.value.verdict
  if (v === '匹配度较高') return 'verdict-good'
  if (v === '暂不匹配') return 'verdict-bad'
  return 'verdict-warn'
})

// ----------------------------------------------------------------------
// 分享图（4.3）：Canvas 现画，只带结论与分数，不带简历原文
// ----------------------------------------------------------------------
const shareOpen = ref(false)
const shareImg = ref('')
const shareAvg = computed(() => {
  const list = (report.value && report.value.scores) || []
  if (!list.length) return 0
  return Math.round(list.reduce((a, b) => a + (Number(b.score) || 0), 0) / list.length)
})
const cardSummary = computed(() => {
  const s = (report.value && report.value.summary) || ''
  if (!s || /暂未生成/.test(s)) return ''
  // 卡片只放一句，太长会在两行后省略
  let one = s.split(/(?<=[。；;])/)[0] || s
  if (one.length > 52) one = one.slice(0, 52)
  return one.replace(/[，,。；;、\s]+$/, '')
})

const shareText = computed(() => {
  const r = report.value
  if (!r) return ''
  const m = jobMatch.value
  const parts = [r.position]
  if (shareAvg.value > 0) parts[0] = `${r.position}｜综合 ${shareAvg.value} 分`
  if (m) parts.push(`${m.verdict}（硬性要求 ${m.summary.met}/${m.summary.total} 项满足）`)
  if (r.summary && !/暂未生成/.test(r.summary)) parts.push(r.summary.replace(/[。；;]\s*$/, ''))
  parts.push('用面试有据练的')
  return parts.join('，')
})

const openShare = () => {
  try {
    shareImg.value = drawShareCard({
      position: (report.value && report.value.position) || '模拟面试',
      scores: (report.value && report.value.scores) || [],
      verdict: jobMatch.value ? jobMatch.value.verdict : '',
      reqMet: jobMatch.value ? jobMatch.value.summary.met : 0,
      reqTotal: jobMatch.value ? jobMatch.value.summary.total : 0,
      summary: cardSummary.value,
      answered: (report.value && report.value.answered) || 0,
      questions: (report.value && report.value.total) || 0,
    })
    shareOpen.value = true
  } catch (e) {
    showToast('分享图生成失败，可先复制文案')
  }
}

const saveShareImage = () => {
  if (!shareImg.value) return
  const a = document.createElement('a')
  a.href = shareImg.value
  a.download = `面试报告-${Date.now()}.png`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  showToast('已保存，手机端可在相册查看')
}

const copyShareText = async () => {
  try {
    await navigator.clipboard.writeText(shareText.value)
    showToast('文案已复制')
  } catch (e) {
    showToast('复制失败，请长按文字手动复制')
  }
}

const comparisonRows = computed(() => {
  const c = comparison.value
  if (!c || !report.value) return []
  return report.value.scores.map((s) => ({
    name: s.name,
    score: s.score,
    prev: c.previous ? c.previous[s.name] : null,
    delta: c.deltas ? c.deltas[s.name] : 0,
  }))
})
const deltaTag = (delta) => {
  if (delta > 0) return { text: `+${delta}`, cls: 'up' }
  if (delta < 0) return { text: `${delta}`, cls: 'down' }
  return { text: '持平', cls: 'flat' }
}

// ----------------------------------------------------------------------
// 历史回看：把 messages 组装成问答对，底部折叠展示
// ----------------------------------------------------------------------
const activeQa = ref([])

const qaList = computed(() => {
  const messages = report.value && report.value.messages
  if (!Array.isArray(messages) || !messages.length) return []
  const list = []
  let current = null
  messages.forEach((msg) => {
    if (msg.role === 'ai') {
      if (current) list.push(current)
      current = { question: msg.content, stage: msg.stage || msg.type || '', answer: '' }
    } else if (msg.role === 'user') {
      if (current) current.answer = msg.content
      else list.push({ question: '', stage: msg.stage || msg.type || '', answer: msg.content })
    }
  })
  if (current) list.push(current)
  return list
})

onMounted(() => {
  loadBehavior()
  loadReport()
  window.addEventListener('resize', handleResize)
})

onBeforeUnmount(() => {
  window.removeEventListener('resize', handleResize)
  if (chart) {
    chart.dispose()
    chart = null
  }
})
</script>

<template>
  <div class="report">
    <van-nav-bar
      :title="isHistory ? '历史报告回看' : '评估与提升报告'"
      left-arrow
      fixed
      placeholder
      @click-left="goBack"
    />

    <!-- 加载中 -->
    <div v-if="loading" class="state-box">
      <van-loading vertical>{{ isHistory ? '正在加载历史记录...' : '报告生成中...' }}</van-loading>
    </div>

    <!-- 无记录 / 失败 -->
    <div v-else-if="errorText" class="state-box">
      <van-empty :description="errorText" />
      <van-button type="primary" size="small" round @click="isHistory ? goBack() : router.push('/')">
        {{ isHistory ? '返回历史记录' : '去解析简历' }}
      </van-button>
    </div>

    <template v-else>
      <!-- 概览 -->
      <div class="summary-card">
        <van-tag v-if="isHistory" type="primary" plain round class="summary-flag">历史场次</van-tag>
        <div class="summary-title">{{ report.position }} · 模拟面试评估报告</div>
        <div class="summary-sub">
          已回答 {{ report.answered }} / {{ report.total }} 题
          <template v-if="isHistory && report.finished">
            · 已完成
          </template>
        </div>
        <div class="summary-text">{{ report.summary }}</div>
        <div class="summary-actions">
          <van-button size="small" plain type="primary" icon="share-o" @click="openShare">生成分享图</van-button>
        </div>
      </div>

      <!-- 岗位匹配度（阶段五 5.3）：只在贴了 JD 的场次出现 -->
      <div v-if="jobMatch" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">岗位匹配度</span>
          <span class="title-bar"></span>
        </div>

        <div class="match-verdict" :class="verdictClass">
          <span class="verdict-text">{{ jobMatch.verdict }}</span>
          <span class="verdict-sub">
            硬性要求 {{ jobMatch.summary.met }} / {{ jobMatch.summary.total }} 项满足
            <template v-if="jobMatch.summary.missing">· {{ jobMatch.summary.missing }} 项未体现</template>
          </span>
        </div>

        <div v-for="(it, i) in jobMatch.items" :key="i" class="match-item">
          <div class="match-head">
            <van-tag :type="it.tag === '必须' ? 'danger' : 'primary'" plain>{{ it.tag }}</van-tag>
            <span class="match-level" :class="levelClass(it.level)">{{ it.level }}</span>
          </div>
          <div class="match-req">{{ it.requirement }}</div>
          <div v-if="it.evidence" class="match-evidence">简历依据：{{ it.evidence }}</div>
        </div>

        <div class="match-note">
          只按硬性要求判定；「满足」必须能指回简历原文，找不到原文一律按「未体现」计。
        </div>
      </div>

      <!-- 雷达图 -->
      <div v-if="report.scores.length" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">能力雷达图</span>
          <span class="title-bar"></span>
        </div>
        <div ref="chartRef" class="chart"></div>
      </div>

      <!-- 分项得分 -->
      <div class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">分项得分</span>
          <span class="title-bar"></span>
        </div>
        <template v-if="report.scores.length">
          <div v-for="item in report.scores" :key="item.name" class="dim">
            <div class="dim-head">
              <span class="dim-name">{{ item.name }}</span>
              <span class="dim-score">{{ item.score }} 分</span>
            </div>
            <van-progress
              :percentage="item.score"
              :stroke-width="8"
              :show-pivot="false"
              :color="item.score >= 85 ? '#07c160' : item.score >= 75 ? '#1989fa' : '#ff976a'"
            />
          </div>
        </template>
        <div v-else class="card-empty">本场面试未完成，暂无分项得分</div>
      </div>

      <!-- 语音表达指标：仅在有语音作答时出现，数值由服务端规则计算 -->
      <div v-if="report.speech" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">语音表达指标</span>
          <span class="title-bar"></span>
        </div>
        <div class="speech-grid">
          <div class="speech-cell">
            <div class="speech-value">{{ report.speech.speed }}</div>
            <div class="speech-label">语速（字/分）</div>
          </div>
          <div class="speech-cell">
            <div class="speech-value">{{ report.speech.pausePerMin }}</div>
            <div class="speech-label">每分钟停顿（次）</div>
          </div>
          <div class="speech-cell">
            <div class="speech-value">{{ report.speech.avgPauseSec }}</div>
            <div class="speech-label">平均停顿（秒）</div>
          </div>
          <div class="speech-cell">
            <div class="speech-value">{{ report.speech.fillerDensity }}%</div>
            <div class="speech-label">填充词占比</div>
          </div>
        </div>
        <div class="speech-note">
          基于 {{ report.speech.sample }} 条语音作答统计，指标由规则从转写文本与录音时长计算。
        </div>
      </div>

      <!-- 跨场次对比 -->
      <div v-if="comparison" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">较上一场对比</span>
          <span class="title-bar"></span>
        </div>
        <div v-for="row in comparisonRows" :key="row.name" class="dim">
          <div class="dim-head">
            <span class="dim-name">{{ row.name }}</span>
            <span class="dim-score">
              <template v-if="row.prev != null">{{ row.prev }} → {{ row.score }}　</template>
              <span :class="['delta', deltaTag(row.delta).cls]">{{ deltaTag(row.delta).text }}</span>
            </span>
          </div>
        </div>
      </div>

      <!-- 多模态行为分析：历史回看且已有语音指标时不再重复，避免「未采集」文案与实际数据打架 -->
      <div v-if="!isHistory || !report.speech" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">多模态行为分析</span>
          <span class="title-bar"></span>
        </div>

        <div v-if="isHistory" class="card-empty">本场未采集到语音作答数据</div>

        <template v-else>
          <div class="behavior-meta">
            本场共采集 {{ behavior.count }} 次作答，
            其中语音作答 {{ behavior.speed != null ? '已记录' : '未记录' }}
          </div>

          <div class="behavior-item">
            <div class="behavior-head">
              <span class="behavior-name">平均思考时长</span>
              <span class="behavior-value">
                {{ behavior.think == null ? '--' : behavior.think }} 秒
              </span>
            </div>
            <van-progress
              :percentage="thinkPercent"
              :stroke-width="8"
              :show-pivot="false"
              :color="behavior.think != null && behavior.think > 15 ? '#ff976a' : '#1989fa'"
            />
            <div class="behavior-hint">建议区间：2 - 15 秒（从提问到开口）</div>
          </div>

          <div class="behavior-item">
            <div class="behavior-head">
              <span class="behavior-name">平均语速</span>
              <span class="behavior-value">
                {{ behavior.speed == null ? '--' : behavior.speed }} 字/分
              </span>
            </div>
            <van-progress
              :percentage="speedPercent"
              :stroke-width="8"
              :show-pivot="false"
              :color="behavior.speed != null && (behavior.speed > 260 || behavior.speed < 150) ? '#ff976a' : '#07c160'"
            />
            <div class="behavior-hint">建议区间：150 - 260 字/分</div>
          </div>

          <div class="behavior-comment">{{ behaviorComment }}</div>
        </template>
      </div>

      <!-- 弱点分析 -->
      <div class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">弱点分析</span>
          <span class="title-bar"></span>
        </div>
        <template v-if="report.weaknesses.length">
          <div v-for="(item, i) in report.weaknesses" :key="item.title" class="block">
            <div class="block-title">{{ i + 1 }}. {{ item.title }}</div>
            <div class="block-text">{{ item.detail }}</div>
          </div>
        </template>
        <div v-else class="card-empty">暂无弱点分析</div>
      </div>

      <!-- 提升计划 -->
      <div class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">针对性练习计划</span>
          <span class="title-bar"></span>
        </div>
        <template v-if="report.plan.length">
          <div v-for="(item, i) in report.plan" :key="item.title" class="block">
            <div class="block-title">{{ i + 1 }}. {{ item.title }}</div>
            <div class="block-text">{{ item.detail }}</div>
          </div>
        </template>
        <div v-else class="card-empty">暂无练习计划</div>
      </div>

      <!-- 第四阶段 4.2：逐题复盘（参考答法 + 遗漏要点） -->
      <div v-if="reviewList.length || reviewsLoading || reviewsError" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">逐题复盘 · 参考答法与遗漏要点</span>
          <span class="title-bar"></span>
        </div>
        <div v-if="reviewsLoading" class="review-loading">
          <van-loading size="18px" vertical>正在按题生成参考答法…</van-loading>
          <div class="review-tip">模型要逐题对照你的回答，约需 10-30 秒</div>
        </div>
        <template v-else-if="reviewList.length">
          <div v-for="item in reviewList" :key="item.i" class="review-item">
            <div class="review-q">
              <span class="review-idx">Q{{ item.i }}</span>
              <span class="review-qtext">{{ item.question }}</span>
            </div>
            <div v-if="item.ref && item.ref.length" class="review-block">
              <div class="review-label ref">参考答法</div>
              <ul class="review-ul">
                <li v-for="(t, k) in item.ref" :key="'r' + k">{{ t }}</li>
              </ul>
            </div>
            <div v-if="item.missed && item.missed.length" class="review-block">
              <div class="review-label missed">遗漏要点</div>
              <ul class="review-ul">
                <li v-for="(t, k) in item.missed" :key="'m' + k">{{ t }}</li>
              </ul>
            </div>
          </div>
        </template>
        <div v-else class="card-empty">{{ reviewsError }}</div>
      </div>

      <!-- 历史回看：本场问答回顾 -->
      <div v-if="isHistory && qaList.length" class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">本场问答回顾</span>
          <span class="title-bar"></span>
        </div>
        <van-collapse v-model="activeQa">
          <van-collapse-item v-for="(qa, i) in qaList" :key="i" :name="i">
            <template #title>
              <div class="qa-title">
                <span class="qa-index">Q{{ i + 1 }}</span>
                <span class="qa-question">{{ qa.question || '（无题目内容）' }}</span>
              </div>
            </template>
            <div v-if="qa.stage" class="qa-stage">{{ qa.stage }}题</div>
            <div class="qa-answer">{{ qa.answer || '本场未作答' }}</div>
          </van-collapse-item>
        </van-collapse>
      </div>

      <!-- 导出 -->
      <div class="footer print-hide">
        <van-button block type="primary" :loading="buildingImg" @click="exportReport">
          导出报告
        </van-button>
        <div class="footer-tip">可导出 PDF，也可以存成一张长图</div>
      </div>
    </template>

    <!-- 导出方式：PDF 预览 / 长图 -->
    <van-action-sheet
      v-model:show="exportSheet"
      :actions="exportActions"
      cancel-text="取消"
      close-on-click-action
      @select="onExportSelect"
    />

    <!-- 长图预览：微信 / iOS 里下载常被拦，这里给「长按保存」兜底 -->
    <van-popup v-model:show="longImgOpen" position="bottom" round class="share-popup">
      <div class="share-panel">
        <div class="share-head">
          <span class="share-title">报告长图</span>
          <van-icon name="cross" @click="longImgOpen = false" />
        </div>
        <div class="share-tip">长按图片可保存到相册；桌面端也可点下面按钮下载</div>
        <div class="long-img-wrap">
          <img v-if="longImg" :src="longImg" class="long-img" alt="面试报告长图" />
        </div>
        <div class="share-actions">
          <van-button size="small" plain type="primary" @click="longImgOpen = false">关闭</van-button>
          <van-button size="small" type="primary" @click="downloadImage">下载图片</van-button>
        </div>
      </div>
    </van-popup>

    <!-- 分享图（4.3） -->
    <van-popup v-model:show="shareOpen" position="bottom" round class="share-popup">
      <div class="share-panel">
        <div class="share-head">
          <span class="share-title">分享这份报告</span>
          <van-icon name="cross" @click="shareOpen = false" />
        </div>
        <div class="share-tip">图里只有分数和结论，不含简历原文</div>
        <img v-if="shareImg" :src="shareImg" class="share-img" alt="面试报告分享图" />
        <div class="share-actions">
          <van-button size="small" plain type="primary" @click="copyShareText">复制文案</van-button>
          <van-button size="small" type="primary" @click="saveShareImage">保存图片</van-button>
        </div>
        <div class="share-text">{{ shareText }}</div>
      </div>
    </van-popup>
  </div>
</template>

<style scoped>
.report {
  min-height: 100vh;
  padding-bottom: 24px;
  background: #f7f8fa;
  text-align: left;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding-top: 120px;
  color: #969799;
}

/* 概览 */
.summary-card {
  margin: 12px;
  padding: 20px 16px;
  text-align: center;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.06);
}

.summary-flag {
  margin-bottom: 8px;
}

.summary-title {
  font-size: 18px;
  font-weight: 600;
  color: #323233;
  word-break: break-word;
}

.summary-sub {
  margin-top: 6px;
  font-size: 12px;
  color: #969799;
}

.summary-text {
  margin-top: 10px;
  font-size: 13px;
  line-height: 1.7;
  color: #646566;
  text-align: left;
}

/* 通用卡片 */
.card {
  margin: 12px;
  padding: 16px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.04);
}

.card-empty {
  padding: 18px 0;
  font-size: 13px;
  color: #969799;
  text-align: center;
}

/* 岗位匹配度 */
.match-verdict {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 10px 12px;
  margin-bottom: 4px;
  border-radius: 8px;
}

.match-verdict.verdict-good {
  background: #f0f9eb;
}

.match-verdict.verdict-warn {
  background: #fffbe6;
}

.match-verdict.verdict-bad {
  background: #fff1f0;
}

.verdict-text {
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}

.verdict-sub {
  font-size: 12px;
  color: #646566;
}

.match-item {
  padding: 10px 0;
  border-bottom: 1px dashed #ebedf0;
}

.match-item:last-of-type {
  border-bottom: none;
}

.match-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
}

.match-level {
  font-size: 12px;
  font-weight: 600;
}

.level-met {
  color: #07c160;
}

.level-partial {
  color: #ff976a;
}

.level-missing {
  color: #ee0a24;
}

.match-req {
  font-size: 13px;
  line-height: 1.6;
  color: #323233;
}

.match-evidence {
  margin-top: 4px;
  padding-left: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: #969799;
  border-left: 2px solid #ebedf0;
}

.match-note {
  margin-top: 10px;
  font-size: 11px;
  line-height: 1.6;
  color: #969799;
}

.card-title {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 12px;
}

.title-bar {
  width: 40px;
  height: 1px;
  background: #ddd;
}

.title-text {
  margin: 0 12px;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}

/* 雷达图 */
.chart {
  width: 100%;
  height: 260px;
}

/* 分项 */
.dim {
  margin-bottom: 14px;
}

.dim:last-child {
  margin-bottom: 0;
}

.dim-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.speech-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 8px;
}

.speech-cell {
  text-align: center;
  padding: 10px 4px;
  background: #f7f8fa;
  border-radius: 8px;
}

.speech-value {
  font-size: 20px;
  font-weight: 600;
  color: #1989fa;
  line-height: 1.2;
}

.speech-label {
  margin-top: 4px;
  font-size: 11px;
  color: #969799;
}

.speech-note {
  margin-top: 10px;
  font-size: 12px;
  color: #969799;
  line-height: 1.5;
}

.dim-name {
  font-size: 14px;
  color: #323233;
}

.dim-score {
  font-size: 14px;
  font-weight: 600;
  color: #1989fa;
}

.delta {
  display: inline-block;
  padding: 0 6px;
  font-size: 12px;
  line-height: 18px;
  border-radius: 4px;
}

.delta.up {
  color: #07c160;
  background: #e8f9f0;
}

.delta.down {
  color: #ee6a50;
  background: #fdeee9;
}

.delta.flat {
  color: #969799;
  background: #f2f3f5;
}

/* 多模态行为分析 */
.behavior-meta {
  margin-bottom: 12px;
  font-size: 12px;
  color: #969799;
}

.behavior-item {
  margin-bottom: 14px;
}

.behavior-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.behavior-name {
  font-size: 14px;
  color: #323233;
}

.behavior-value {
  font-size: 14px;
  font-weight: 600;
  color: #1989fa;
}

.behavior-hint {
  margin-top: 6px;
  font-size: 11px;
  color: #c8c9cc;
}

.behavior-comment {
  margin-top: 4px;
  padding: 10px 12px;
  font-size: 13px;
  line-height: 1.7;
  color: #323233;
  background: #f2f8ff;
  border-radius: 6px;
}

/* 弱点 / 计划 */
.block {
  margin-bottom: 14px;
}

.block:last-child {
  margin-bottom: 0;
}

.block-title {
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}

.block-text {
  margin-top: 6px;
  font-size: 13px;
  line-height: 1.7;
  color: #646566;
}

/* 逐题复盘 */
.review-loading {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 12px;
  color: #969799;
}

.review-tip {
  font-size: 12px;
  color: #c8c9cc;
}

.review-item {
  padding: 12px 0;
  border-top: 1px solid #f0f2f5;
}

.review-item:first-child {
  padding-top: 4px;
  border-top: none;
}

.review-q {
  display: flex;
  gap: 6px;
  font-size: 14px;
  font-weight: 600;
  color: #323233;
  line-height: 1.5;
  word-break: break-word;
}

.review-idx {
  flex: none;
  color: #1989fa;
}

.review-qtext {
  flex: 1;
}

.review-block {
  margin-top: 8px;
}

.review-label {
  display: inline-block;
  margin-bottom: 4px;
  padding: 1px 8px;
  font-size: 12px;
  border-radius: 10px;
}

.review-label.ref {
  color: #07c160;
  background: rgba(7, 193, 96, 0.1);
}

.review-label.missed {
  color: #ee0a24;
  background: rgba(238, 10, 36, 0.08);
}

.review-ul {
  margin: 0;
  padding-left: 18px;
  font-size: 13px;
  color: #646566;
  line-height: 1.6;
}

.review-ul li {
  margin-bottom: 2px;
}

/* 历史回看问答 */
.qa-collapse {
  --van-collapse-item-content-padding: 0 12px 12px;
}

.qa-title {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding-right: 8px;
}

.qa-index {
  flex-shrink: 0;
  padding: 0 6px;
  font-size: 11px;
  line-height: 18px;
  color: #1989fa;
  background: #f2f8ff;
  border-radius: 4px;
}

.qa-question {
  flex: 1;
  overflow: hidden;
  font-size: 14px;
  line-height: 1.5;
  color: #323233;
  text-align: left;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.qa-stage {
  display: inline-block;
  margin-bottom: 6px;
  padding: 0 6px;
  font-size: 11px;
  line-height: 18px;
  color: #969799;
  background: #f7f8fa;
  border-radius: 4px;
}

.qa-answer {
  font-size: 13px;
  line-height: 1.7;
  color: #646566;
  white-space: pre-wrap;
  word-break: break-word;
  text-align: left;
}

/* 导出 */
.footer {
  padding: 4px 16px 0;
}

.footer :deep(.van-button) {
  border-radius: 10px;
}

.footer-tip {
  margin-top: 8px;
  font-size: 12px;
  color: #969799;
  text-align: center;
}

/* 长图预览：限高滚动，避免超长图把弹层撑到屏幕外 */
.long-img-wrap {
  max-height: 58vh;
  margin-top: 12px;
  overflow-y: auto;
  border-radius: 12px;
  background: #f2f3f5;
  -webkit-overflow-scrolling: touch;
}

.long-img {
  display: block;
  width: 100%;
}

/* 打印：只保留报告正文 */
@media print {
  .print-hide {
    display: none !important;
  }

  .report {
    padding-bottom: 0;
    background: #fff;
  }

  :global(.van-nav-bar),
  :global(.van-tabbar) {
    display: none !important;
  }

  .card,
  .summary-card {
    box-shadow: none;
    border: 1px solid #eee;
  }
}

/* 分享图 */
.summary-actions {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
}

.share-popup {
  padding-bottom: env(safe-area-inset-bottom);
}

.share-panel {
  padding: 16px 16px 20px;
}

.share-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 16px;
  font-weight: 600;
  color: #323233;
}

.share-tip {
  margin-top: 4px;
  font-size: 12px;
  color: #969799;
}

.share-img {
  width: 100%;
  margin-top: 12px;
  border-radius: 12px;
  display: block;
}

.share-actions {
  display: flex;
  gap: 12px;
  justify-content: center;
  margin-top: 14px;
}

.share-text {
  margin-top: 12px;
  padding: 10px 12px;
  background: #f7f8fa;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: #646566;
  word-break: break-all;
}
</style>
