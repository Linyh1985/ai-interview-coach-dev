<script setup>
import { onMounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { listSessions } from '../utils/ai'

const router = useRouter()

const sessions = ref([])
const loading = ref(true)
const errorText = ref('')

// 平均分：scores 为空视为未完成。口径固定为四个核心维度——表达流畅度只在
// 语音作答时出现，若计入平均，同一个人用文字和用语音会算出不同的总分
const CORE_DIMENSIONS = ['逻辑表达', '专业度', '项目深度', '抗压能力']
const averageScore = (scores) => {
  if (!Array.isArray(scores) || !scores.length) return null
  const core = scores.filter((item) => CORE_DIMENSIONS.includes(item.name))
  const list = core.length ? core : scores
  const sum = list.reduce((acc, item) => acc + (Number(item.score) || 0), 0)
  return Math.round(sum / list.length)
}

const loadSessions = async () => {
  loading.value = true
  errorText.value = ''
  try {
    const res = await listSessions()
    sessions.value = (res.sessions || []).map((item) => ({
      ...item,
      avg: averageScore(item.scores),
      summaryLine: (item.summary || '').split('\n')[0],
    }))
  } catch (error) {
    errorText.value = error.message || '历史记录加载失败，请稍后重试'
  } finally {
    loading.value = false
  }
}

const openDetail = (item) => {
  router.push({ path: '/report', query: { sid: item.sessionId } })
}

const scoreClass = (avg) => {
  if (avg == null) return 'score-none'
  if (avg >= 85) return 'score-good'
  if (avg >= 75) return 'score-mid'
  return 'score-low'
}

onMounted(loadSessions)
</script>

<template>
  <div class="history-page">
    <van-nav-bar title="历史记录" left-arrow fixed placeholder @click-left="router.push('/')">
      <template #right>
        <span class="nav-action" @click="loadSessions">刷新</span>
      </template>
    </van-nav-bar>

    <!-- 加载中 -->
    <div v-if="loading" class="state-box">
      <van-loading vertical>正在加载历史记录...</van-loading>
    </div>

    <!-- 加载失败 -->
    <div v-else-if="errorText" class="state-box">
      <van-empty image="error" :description="errorText" />
      <van-button size="small" type="primary" plain round @click="loadSessions">
        重新加载
      </van-button>
    </div>

    <!-- 空状态 -->
    <van-empty
      v-else-if="!sessions.length"
      image="search"
      description="还没有面试记录，先去完成一次模拟面试"
    >
      <van-button size="small" type="primary" round @click="router.push('/')">
        去解析简历
      </van-button>
    </van-empty>

    <!-- 场次列表 -->
    <div v-else class="list">
      <div class="list-head">共 {{ sessions.length }} 场面试记录</div>

      <div
        v-for="item in sessions"
        :key="item.sessionId"
        class="session-card"
        @click="openDetail(item)"
      >
        <div class="card-top">
          <span class="card-position">{{ item.position || '未命名岗位' }}</span>
          <van-tag :type="item.finished ? 'success' : 'warning'" plain round>
            {{ item.finished ? '已完成' : '进行中' }}
          </van-tag>
        </div>

        <div class="card-meta">
          <van-icon name="clock-o" />
          <span>{{ item.createdAt }}</span>
          <span v-if="item.degraded" class="meta-flag">默认题库</span>
        </div>

        <div class="card-body">
          <div class="score-box" :class="scoreClass(item.avg)">
            <template v-if="item.avg != null">
              <span class="score-num">{{ item.avg }}</span>
              <span class="score-unit">平均分</span>
            </template>
            <span v-else class="score-none-text">未完成</span>
          </div>
          <div class="card-summary">{{ item.summaryLine || '暂无本场摘要' }}</div>
        </div>

        <div class="card-foot">
          <span>查看本场报告与问答回顾</span>
          <van-icon name="arrow" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.history-page {
  min-height: 100vh;
  padding-bottom: 16px;
  background: #f7f8fa;
  text-align: left;
}

.nav-action {
  font-size: 14px;
  color: #1989fa;
}

.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding-top: 100px;
  color: #969799;
}

.list {
  padding: 12px;
}

.list-head {
  margin: 0 4px 10px;
  font-size: 12px;
  color: #969799;
}

.session-card {
  margin-bottom: 12px;
  padding: 16px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.06);
  transition: transform 0.15s ease, box-shadow 0.15s ease;
}

.session-card:active {
  transform: scale(0.99);
  box-shadow: 0 1px 4px rgba(25, 137, 250, 0.08);
}

.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.card-position {
  flex: 1;
  overflow: hidden;
  font-size: 16px;
  font-weight: 600;
  color: #323233;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.card-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 8px;
  font-size: 12px;
  color: #969799;
}

.meta-flag {
  margin-left: 4px;
  padding: 0 6px;
  font-size: 11px;
  color: #ff976a;
  background: #fff7e8;
  border-radius: 4px;
}

.card-body {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 12px;
}

.score-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 64px;
  height: 64px;
  border-radius: 12px;
  background: #f2f8ff;
}

.score-num {
  font-size: 22px;
  font-weight: 700;
  line-height: 1.1;
  color: #1989fa;
}

.score-unit {
  margin-top: 2px;
  font-size: 11px;
  color: #969799;
}

.score-good {
  background: #eafaf1;
}

.score-good .score-num {
  color: #07c160;
}

.score-mid {
  background: #f2f8ff;
}

.score-low {
  background: #fff7e8;
}

.score-low .score-num {
  color: #ff976a;
}

.score-none {
  background: #f7f8fa;
}

.score-none-text {
  font-size: 12px;
  color: #969799;
}

.card-summary {
  flex: 1;
  display: -webkit-box;
  overflow: hidden;
  font-size: 13px;
  line-height: 1.6;
  color: #646566;
  word-break: break-word;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

.card-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 12px;
  padding-top: 10px;
  font-size: 12px;
  color: #1989fa;
  border-top: 1px dashed #ebedf0;
}
</style>
