<script setup>
// 历史记录页（场次列表 + 回看；接口：listSessions、getSessionDetail）
import { ref } from 'vue'
import { listSessions } from '../../utils/api'

const sessions = ref([])
const loading = ref(true)
const errorText = ref('')

const averageScore = (scores) => {
  if (!Array.isArray(scores) || !scores.length) return null
  const sum = scores.reduce((acc, item) => acc + (Number(item.score) || 0), 0)
  return Math.round(sum / scores.length)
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
  } catch (e) {
    errorText.value = e.message || '历史记录加载失败'
  } finally {
    loading.value = false
  }
}

const openDetail = (item) => {
  uni.navigateTo({ url: `/pages/report/index?sid=${item.sessionId}` })
}

loadSessions()
</script>

<template>
  <view class="page">
    <view v-if="loading" class="state-box">
      <view class="state-text">正在加载历史记录...</view>
    </view>

    <view v-else-if="errorText" class="state-box">
      <view class="state-text">{{ errorText }}</view>
      <button size="mini" @click="loadSessions">重新加载</button>
    </view>

    <view v-else-if="!sessions.length" class="state-box">
      <view class="state-text">还没有面试记录，先去完成一次模拟面试</view>
    </view>

    <view v-else class="list">
      <view class="list-head">共 {{ sessions.length }} 场面试记录</view>
      <view
        v-for="item in sessions"
        :key="item.sessionId"
        class="session-card"
        @click="openDetail(item)"
      >
        <view class="card-top">
          <view class="card-position">{{ item.position || '未命名岗位' }}</view>
          <view class="tag" :class="item.finished ? 'tag-done' : 'tag-doing'">
            {{ item.finished ? '已完成' : '进行中' }}
          </view>
        </view>
        <view class="card-meta">
          <text>{{ item.createdAt }}</text>
          <text v-if="item.degraded" class="meta-flag">默认题库</text>
        </view>
        <view class="card-summary">{{ item.summaryLine || '暂无本场摘要' }}</view>
      </view>
    </view>
  </view>
</template>

<style scoped>
.page {
  min-height: 100vh;
  background: #f7f8fa;
  padding-bottom: 32rpx;
}
.state-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 20rpx;
  padding-top: 160rpx;
  color: #969799;
}
.state-text {
  font-size: 26rpx;
}
.list {
  padding: 24rpx;
}
.list-head {
  margin: 0 8rpx 20rpx;
  font-size: 24rpx;
  color: #969799;
}
.session-card {
  margin-bottom: 24rpx;
  padding: 32rpx;
  background: #fff;
  border-radius: 24rpx;
}
.card-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16rpx;
}
.card-position {
  flex: 1;
  font-size: 30rpx;
  font-weight: 600;
  color: #323233;
}
.tag {
  font-size: 22rpx;
  padding: 4rpx 16rpx;
  border-radius: 20rpx;
}
.tag-done {
  color: #07c160;
  background: #eafaf1;
}
.tag-doing {
  color: #ff976a;
  background: #fff7e8;
}
.card-meta {
  display: flex;
  gap: 16rpx;
  margin-top: 16rpx;
  font-size: 24rpx;
  color: #969799;
}
.meta-flag {
  color: #ff976a;
}
.card-summary {
  margin-top: 16rpx;
  font-size: 26rpx;
  line-height: 1.6;
  color: #646566;
}
</style>
