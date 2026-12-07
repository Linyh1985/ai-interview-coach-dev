<script setup>
import { computed, ref } from 'vue'
import { onLoad } from '@dcloudio/uni-app'
import * as echarts from 'echarts/core'
import { RadarChart } from 'echarts/charts'
import { RadarComponent, TooltipComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import UniEcharts from 'uni-echarts'
import { provideEcharts } from 'uni-echarts/shared'
import { fetchReport, getSessionDetail } from '../../utils/api'

// 按需注册雷达图所需模块，避免整包 echarts
echarts.use([RadarChart, RadarComponent, TooltipComponent, CanvasRenderer])
provideEcharts(echarts)

// 历史回看：?sid=xxx；无 sid 走「本场报告」
const sid = ref('')
const isHistory = ref(false)

const report = ref(null)
const loading = ref(true)
const errorText = ref('')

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
  return {
    position: detail.position || '本场面试',
    summary: detail.summary || '本场面试暂未生成总结。',
    scores: Array.isArray(detail.scores) ? detail.scores : [],
    weaknesses: detail.weaknesses || [],
    plan: detail.plan || [],
    comparison: detail.comparison || null,
    answered,
    total,
    finished: !!detail.finished,
    messages,
    jobMatch: detail.jobMatch || null,
  }
}

const loadReport = async () => {
  const sessionId = sid.value || uni.getStorageSync('interview_session_id')
  if (!sessionId) {
    errorText.value = '还没有面试记录，请先完成一次模拟面试'
    loading.value = false
    return
  }
  loading.value = true
  errorText.value = ''
  try {
    report.value = sid.value
      ? buildHistoryReport(await getSessionDetail(sid.value))
      : await fetchReport(sessionId)
  } catch (error) {
    errorText.value = error.message || '报告加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

// 行为指标：文字兜底只采集思考时长；语速待语音插件接入
const behavior = ref({ think: null, speed: null, count: 0 })

const loadBehavior = () => {
  if (isHistory.value) return
  let raw = null
  try {
    raw = JSON.parse(uni.getStorageSync('interview_metrics') || 'null')
  } catch {
    raw = null
  }
  const sessionId = uni.getStorageSync('interview_session_id')
  if (!raw || raw.sessionId !== sessionId || !Array.isArray(raw.items) || !raw.items.length) return

  const thinks = raw.items.map((i) => i.think).filter((v) => typeof v === 'number' && v > 0)
  const speeds = raw.items.map((i) => i.speed).filter((v) => typeof v === 'number' && v > 0)
  const avg = (list) => (list.length ? Math.round(list.reduce((s, v) => s + v, 0) / list.length) : null)

  behavior.value = { think: avg(thinks), speed: avg(speeds), count: raw.items.length }
}

const behaviorComment = computed(() => {
  const { think, speed, count } = behavior.value
  if (!count || (think == null && speed == null)) {
    return '本场以文字作答为主，暂未采集到语速数据；接入语音作答后可获得更完整的行为分析。'
  }
  const parts = []
  if (speed != null) {
    if (speed > 260) parts.push('语速较快，建议放慢节奏，让表达更清晰')
    else if (speed < 150) parts.push('语速偏慢，可以适当提高节奏')
    else parts.push('语速适中，表达节奏比较自然')
  }
  if (think != null) {
    if (think > 15) parts.push('思考时间偏长，建议先给结论再补充细节')
    else if (think < 2) parts.push('反应很快，但建议先组织好结构再作答')
    else parts.push('思考时长处在合理区间，节奏把控不错')
  }
  return `${parts.join('；')}。`
})

// 跨场次对比：有历史场次时展示各维度本场 vs 上场及差值；首场/历史回看无此数据
const comparison = computed(() => (report.value && report.value.comparison) || null)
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

// 问答回顾组装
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

const qaExpanded = ref(false)
const toggleQa = () => {
  qaExpanded.value = !qaExpanded.value
}

// 雷达图配置：四维得分，max 100
const radarOption = computed(() => {
  const scores = report.value && report.value.scores ? report.value.scores : []
  return {
    color: ['#1989fa'],
    tooltip: {},
    radar: {
      indicator: scores.map((item) => ({ name: item.name, max: 100 })),
      radius: '62%',
      splitNumber: 4,
      axisName: { color: '#646566', fontSize: 12 },
      splitLine: { lineStyle: { color: '#e5e8ef' } },
      splitArea: { areaStyle: { color: ['#ffffff', '#f7f8fa'] } },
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
            value: scores.map((item) => item.score),
          },
        ],
      },
    ],
  }
})

// 岗位匹配度（只有贴了 JD 的场次才有）
const jobMatch = computed(() => (report.value && report.value.jobMatch) || null)
const verdictTone = computed(() => {
  const v = jobMatch.value && jobMatch.value.verdict
  if (v === '匹配度较高') return { cls: 'tone-good', color: '#07c160' }
  if (v === '暂不匹配') return { cls: 'tone-bad', color: '#ee0a24' }
  return { cls: 'tone-warn', color: '#ff8f1f' }
})

const scoreColor = (score) => {
  if (score >= 80) return '#07c160'
  if (score >= 60) return '#1989fa'
  return '#ff976a'
}

const goBack = () => {
  if (isHistory.value) {
    uni.navigateBack({ fail: () => uni.reLaunch({ url: '/pages/history/index' }) })
  } else {
    uni.switchTab({ url: '/pages/home/index' })
  }
}

onLoad((options) => {
  sid.value = (options && options.sid) || ''
  isHistory.value = Boolean(sid.value)
  loadBehavior()
  loadReport()
})
</script>

<template>
  <view class="report">
    <!-- 导航 -->
    <view class="nav-bar">
      <view class="nav-back" @click="goBack">‹ 返回</view>
      <view class="nav-title">{{ isHistory ? '历史报告回看' : '评估与提升报告' }}</view>
      <view class="nav-placeholder"></view>
    </view>

    <!-- 加载中 -->
    <view v-if="loading" class="state-box">
      <view class="state-text">{{ isHistory ? '正在加载历史记录...' : '报告生成中...' }}</view>
    </view>

    <!-- 无记录 / 失败 -->
    <view v-else-if="errorText" class="state-box">
      <view class="state-text">{{ errorText }}</view>
      <button class="btn-primary state-btn" @click="isHistory ? goBack() : goBack()">
        {{ isHistory ? '返回历史记录' : '去解析简历' }}
      </button>
    </view>

    <template v-else-if="report">
      <!-- 概览 -->
      <view class="summary-card">
        <view v-if="isHistory" class="summary-flag">历史场次</view>
        <view class="summary-title">{{ report.position }} · 模拟面试评估报告</view>
        <view class="summary-sub">
          已回答 {{ report.answered }} / {{ report.total }} 题
          <text v-if="isHistory && report.finished"> · 已完成</text>
        </view>
        <view class="summary-text">{{ report.summary }}</view>
      </view>

      <!-- 岗位匹配度：贴了 JD 才有 -->
      <view v-if="jobMatch" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">岗位匹配度</view>
          <view class="title-bar"></view>
        </view>
        <view class="match-head">
          <text class="match-verdict" :style="{ color: verdictTone.color }">{{ jobMatch.verdict }}</text>
          <text class="match-sum">硬性要求 {{ jobMatch.summary.met }} / {{ jobMatch.summary.total }} 项满足</text>
        </view>
        <view v-for="(item, i) in jobMatch.items" :key="i" class="req-row">
          <text class="req-badge" :class="item.level === '满足' ? 'badge-ok' : item.level === '部分满足' ? 'badge-part' : 'badge-miss'">
            {{ item.level }}
          </text>
          <view class="req-body">
            <view class="req-name">{{ item.requirement }}</view>
            <view v-if="item.evidence" class="req-ev">简历依据：{{ item.evidence }}</view>
          </view>
        </view>
      </view>

      <!-- 能力雷达图 -->
      <view v-if="report.scores.length" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">能力雷达图</view>
          <view class="title-bar"></view>
        </view>
        <uni-echarts custom-style="height: 280px" :option="radarOption" />
      </view>

      <!-- 分项得分（进度条明细） -->
      <view v-if="report.scores.length" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">能力得分</view>
          <view class="title-bar"></view>
        </view>
        <view v-for="item in report.scores" :key="item.name" class="score-row">
          <view class="score-head">
            <text class="score-name">{{ item.name }}</text>
            <text class="score-value" :style="{ color: scoreColor(item.score) }">{{ item.score }} 分</text>
          </view>
          <view class="score-track">
            <view class="score-fill" :style="{ width: item.score + '%', background: scoreColor(item.score) }"></view>
          </view>
        </view>
      </view>

      <!-- 跨场次对比 -->
      <view v-if="comparison" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">较上一场对比</view>
          <view class="title-bar"></view>
        </view>
        <view v-for="row in comparisonRows" :key="row.name" class="score-row">
          <view class="score-head">
            <text class="score-name">{{ row.name }}</text>
            <text class="score-value">
              <text v-if="row.prev != null">{{ row.prev }} → {{ row.score }}　</text>
              <text :class="['delta', deltaTag(row.delta).cls]">{{ deltaTag(row.delta).text }}</text>
            </text>
          </view>
        </view>
      </view>

      <!-- 行为点评 -->
      <view class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">作答表现</view>
          <view class="title-bar"></view>
        </view>
        <view class="behavior-comment">{{ behaviorComment }}</view>
      </view>

      <!-- 弱点 -->
      <view v-if="report.weaknesses.length" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">待改进项</view>
          <view class="title-bar"></view>
        </view>
        <view v-for="(w, i) in report.weaknesses" :key="i" class="point-item">
          <view class="point-title">{{ w.title }}</view>
          <view class="point-detail">{{ w.detail }}</view>
        </view>
      </view>

      <!-- 提升计划 -->
      <view v-if="report.plan.length" class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">提升计划</view>
          <view class="title-bar"></view>
        </view>
        <view v-for="(p, i) in report.plan" :key="i" class="point-item">
          <view class="point-title">{{ p.title }}</view>
          <view class="point-detail">{{ p.detail }}</view>
        </view>
      </view>

      <!-- 问答回顾 -->
      <view v-if="qaList.length" class="card">
        <view class="qa-head" @click="toggleQa">
          <view class="card-title qa-title">
            <view class="title-bar"></view>
            <view class="title-text">问答回顾（{{ qaList.length }}）</view>
            <view class="title-bar"></view>
          </view>
          <view class="qa-toggle">{{ qaExpanded ? '收起 ▲' : '展开 ▼' }}</view>
        </view>
        <view v-if="qaExpanded">
          <view v-for="(qa, i) in qaList" :key="i" class="qa-item">
            <view class="qa-stage" v-if="qa.stage">{{ qa.stage }}</view>
            <view class="qa-q">问：{{ qa.question }}</view>
            <view class="qa-a" v-if="qa.answer">答：{{ qa.answer }}</view>
          </view>
        </view>
      </view>
    </template>
  </view>
</template>

<style scoped>
.report {
  min-height: 100vh;
  background: #f7f8fa;
  padding-bottom: 32rpx;
}

.nav-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 92rpx;
  padding: 0 24rpx;
  background: #fff;
  border-bottom: 1rpx solid #f2f3f5;
}

.nav-back {
  font-size: 28rpx;
  color: #1989fa;
  width: 120rpx;
}

.nav-title {
  font-size: 32rpx;
  font-weight: 600;
  color: #323233;
}

.nav-placeholder {
  width: 120rpx;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24rpx;
  padding-top: 160rpx;
  color: #969799;
}

.state-text {
  font-size: 26rpx;
}

.state-btn {
  width: 280rpx;
}

.summary-card {
  margin: 24rpx;
  padding: 32rpx;
  background: #fff;
  border-radius: 24rpx;}

.summary-flag {
  display: inline-block;
  padding: 4rpx 20rpx;
  border: 1rpx solid #1989fa;
  color: #1989fa;
  border-radius: 20rpx;
  font-size: 22rpx;
  margin-bottom: 16rpx;
}

.summary-title {
  font-size: 32rpx;
  font-weight: 600;
  color: #323233;
}

.summary-sub {
  margin-top: 12rpx;
  font-size: 24rpx;
  color: #969799;
}

.summary-text {
  margin-top: 20rpx;
  font-size: 26rpx;
  line-height: 1.7;
  color: #646566;
}

.card {
  margin: 24rpx;
  padding: 32rpx;
  background: #fff;
  border-radius: 24rpx;
}

.card-title {
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 24rpx;
}

.title-bar {
  width: 80rpx;
  height: 1rpx;
  background: #ddd;
}

.title-text {
  margin: 0 24rpx;
  font-size: 30rpx;
  font-weight: 600;
  color: #323233;
}

.score-row {
  margin-bottom: 24rpx;
}

.score-row:last-child {
  margin-bottom: 0;
}

.score-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12rpx;
}

.score-name {
  font-size: 26rpx;
  color: #323233;
}

.score-value {
  font-size: 26rpx;
  font-weight: 600;
}

.score-track {
  height: 16rpx;
  background: #ebedf0;
  border-radius: 8rpx;
  overflow: hidden;
}

.score-fill {
  height: 100%;
  border-radius: 8rpx;
}

.delta {
  display: inline-block;
  padding: 0 12rpx;
  font-size: 22rpx;
  line-height: 32rpx;
  border-radius: 8rpx;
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

.behavior-comment {
  font-size: 26rpx;
  line-height: 1.7;
  color: #646566;
}

.point-item {
  margin-bottom: 24rpx;
}

.point-item:last-child {
  margin-bottom: 0;
}

.point-title {
  font-size: 26rpx;
  font-weight: 600;
  color: #323233;
}

.point-detail {
  margin-top: 8rpx;
  font-size: 25rpx;
  line-height: 1.6;
  color: #646566;
}

.qa-head {
  position: relative;
}

.qa-title {
  margin-bottom: 0;
}

.qa-toggle {
  position: absolute;
  right: 0;
  top: 0;
  font-size: 22rpx;
  color: #969799;
}

.qa-item {
  padding: 20rpx 0;
  border-top: 1rpx dashed #ebedf0;
}

.qa-stage {
  display: inline-block;
  font-size: 20rpx;
  color: #1989fa;
  border: 1rpx solid #cde7ff;
  border-radius: 12rpx;
  padding: 2rpx 14rpx;
  margin-bottom: 10rpx;
}

.qa-q {
  font-size: 26rpx;
  line-height: 1.6;
  color: #323233;
}

.qa-a {
  margin-top: 10rpx;
  font-size: 25rpx;
  line-height: 1.6;
  color: #646566;
}

.btn-primary {
  border-radius: 16rpx;
  background: #1989fa;
  color: #fff;
  font-size: 28rpx;
  height: 80rpx;
  line-height: 80rpx;
}

.match-head {
  display: flex;
  align-items: baseline;
  gap: 16rpx;
  margin-bottom: 20rpx;
}

.match-verdict {
  font-size: 32rpx;
  font-weight: 600;
}

.match-sum {
  font-size: 22rpx;
  color: #969799;
}

.req-row {
  display: flex;
  align-items: flex-start;
  gap: 14rpx;
  padding: 14rpx 0;
  border-top: 1rpx solid #f2f3f5;
}

.req-badge {
  flex-shrink: 0;
  font-size: 20rpx;
  padding: 2rpx 12rpx;
  border-radius: 8rpx;
  margin-top: 2rpx;
}

.badge-ok {
  color: #07c160;
  background: #f2fbf4;
}

.badge-part {
  color: #ff8f1f;
  background: #fff7e8;
}

.badge-miss {
  color: #ee0a24;
  background: #fff1f0;
}

.req-body {
  flex: 1;
}

.req-name {
  font-size: 26rpx;
  color: #323233;
  line-height: 1.5;
}

.req-ev {
  margin-top: 6rpx;
  font-size: 22rpx;
  color: #969799;
  line-height: 1.5;
}
</style>
