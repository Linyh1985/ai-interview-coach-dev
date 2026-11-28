<script setup>
import { computed, onMounted, ref } from 'vue'
import { chatWithAI, resetSession } from '../../utils/api'

// 岗位画像由解析页写入 storage；兜底取「目标岗位」
let profile = null
try {
  profile = JSON.parse(uni.getStorageSync('interview_profile') || 'null')
} catch {
  profile = null
}
const position = (profile && profile.position) || '目标岗位'

// 会话 id：解析时生成，保证解析、面试、报告三段数据打通
const SESSION_KEY = 'interview_session_id'
const sessionId = ref(
  uni.getStorageSync(SESSION_KEY) || `s-${Date.now()}-${Math.round(Math.random() * 100000)}`,
)
uni.setStorageSync(SESSION_KEY, sessionId.value)

const WELCOME =
  '你好，我是本场面试官。今天的提问会围绕你的简历和岗位要求展开，包含技术、项目和行为三类问题，过程中我会根据你的回答继续追问。准备好我们就开始。'

const STORAGE_KEY = 'interview_chat_history'
const savedMessages = uni.getStorageSync(STORAGE_KEY)
const messages = ref(savedMessages ? JSON.parse(savedMessages) : [])

const PROGRESS_KEY = 'interview_progress'
const savedProgress = uni.getStorageSync(PROGRESS_KEY)
const progress = ref(
  savedProgress
    ? JSON.parse(savedProgress)
    : { index: -1, total: 0, type: '', stage: '', finished: false },
)

const inputText = ref('')
const sending = ref(false)

// ============ 同声传译插件（微信语音识别） ============
// 注意：该插件仅限非个人主体（企业/个体户等）小程序添加；个人主体申请被拒（错误码 89260）。
// 未在 manifest 声明插件时，requirePlugin 取不到，下面自动降级为文字作答，不阻塞面试。
// 换非个人主体并在后台添加插件后，在 manifest.mp-weixin.plugins 补回 WechatSI 声明即可启用。
let recoManager = null
const recognizing = ref(false)

const getRecoManager = () => {
  if (recoManager) return recoManager
  try {
    const plugin = requirePlugin('WechatSI')
    if (!plugin || typeof plugin.getRecordRecognitionManager !== 'function') return null
    recoManager = plugin.getRecordRecognitionManager()
    recoManager.onStop((res) => {
      recognizing.value = false
      const text = ((res && res.result) || '').trim()
      if (text) {
        inputText.value = inputText.value ? `${inputText.value} ${text}` : text
        uni.showToast({ title: '语音已填入作答框', icon: 'none' })
      }
    })
    recoManager.onError(() => {
      recognizing.value = false
      uni.showToast({ title: '语音识别失败，请用文字作答', icon: 'none' })
    })
  } catch (e) {
    recoManager = null
  }
  return recoManager
}

// 点按开始/停止录音；识别结果回填输入框，由用户确认后发送
const onVoiceToggle = () => {
  if (progress.value.finished) return
  if (recognizing.value) {
    const m = getRecoManager()
    if (m) m.stop()
    recognizing.value = false
    return
  }
  const m = getRecoManager()
  if (!m) {
    uni.showToast({ title: '语音暂未开放，请用文字作答', icon: 'none' })
    return
  }
  recognizing.value = true
  m.start({ duration: 30000, lang: 'zh_CN' })
}

// 行为指标：思考时长（秒）+ 字数；语音语速待同声传译插件接入后采集
const METRICS_KEY = 'interview_metrics'
let questionAt = 0

const persistMessages = () => uni.setStorageSync(STORAGE_KEY, JSON.stringify(messages.value))
const persistProgress = () => uni.setStorageSync(PROGRESS_KEY, JSON.stringify(progress.value))

const saveMetric = (metric) => {
  let raw = null
  try {
    raw = JSON.parse(uni.getStorageSync(METRICS_KEY) || 'null')
  } catch {
    raw = null
  }
  const store = raw && raw.sessionId === sessionId.value ? raw : { sessionId: sessionId.value, items: [] }
  store.items.push(metric)
  uni.setStorageSync(METRICS_KEY, JSON.stringify(store))
}

// 进度
const progressPercent = computed(() => {
  if (!progress.value.total) return 0
  if (progress.value.finished) return 100
  return Math.round(((progress.value.index + 1) / progress.value.total) * 100)
})

const progressLabel = computed(() => {
  if (!progress.value.total) return '准备开始'
  if (progress.value.finished) return `面试已结束 · 共 ${progress.value.total} 题`
  return `第 ${progress.value.index + 1} / ${progress.value.total} 题`
})

const progressStage = computed(() => {
  if (progress.value.finished) return '请查看评估报告'
  if (!progress.value.total) return '模拟面试'
  return [progress.value.type, progress.value.stage].filter(Boolean).join(' · ')
})

let msgId = 0
const addMessage = (role, content, loading = false) => {
  messages.value.push({ id: ++msgId, role, content, loading })
  persistMessages()
}

const sendMessage = async () => {
  const text = inputText.value.trim()
  if (!text || sending.value || progress.value.finished) return

  // 文字输入：记录思考时长与字数；语速待语音接入
  const metric = {
    think: questionAt ? Math.max(1, Math.round((Date.now() - questionAt) / 1000)) : null,
    speed: null,
    chars: text.replace(/\s/g, '').length,
    source: 'text',
  }
  saveMetric(metric)

  addMessage('user', text)
  inputText.value = ''
  sending.value = true
  messages.value.push({ id: ++msgId, role: 'ai', content: '正在思考中...', loading: true })
  persistMessages()

  try {
    const res = await chatWithAI({ sessionId: sessionId.value, message: text })
    messages.value.pop()
    progress.value = {
      index: res.index,
      total: res.total,
      type: res.type,
      stage: res.stage,
      finished: res.finished,
    }
    persistProgress()
    addMessage('ai', res.content)
    questionAt = res.finished ? 0 : Date.now()
  } catch (error) {
    messages.value.pop()
    addMessage('ai', error.message || 'AI 服务暂时不可用，请稍后再试~')
  } finally {
    sending.value = false
  }
}

const goReport = () => {
  uni.switchTab({ url: '/pages/report/index' })
}

// 清空记录：前端 + 后端会话一起重置
const clearHistory = () => {
  uni.showModal({
    title: '重新面试',
    content: '将清空本场对话并从头开始，确定吗？',
    success: async (res) => {
      if (!res.confirm) return
      try {
        await resetSession(sessionId.value)
      } catch {
        // 后端重置失败不阻塞前端重新开始
      }
      sessionId.value = `s-${Date.now()}-${Math.round(Math.random() * 100000)}`
      uni.setStorageSync(SESSION_KEY, sessionId.value)
      messages.value = []
      uni.removeStorageSync(STORAGE_KEY)
      uni.removeStorageSync(METRICS_KEY)
      progress.value = { index: -1, total: 0, type: '', stage: '', finished: false }
      uni.removeStorageSync(PROGRESS_KEY)
      questionAt = 0
      addMessage('ai', WELCOME)
      uni.showToast({ title: '已重新开始', icon: 'success' })
    },
  })
}

onMounted(() => {
  if (messages.value.length === 0) addMessage('ai', WELCOME)
})
</script>

<template>
  <view class="ai-chat">
    <!-- 顶部 -->
    <view class="header">
      <view class="header-left">
        <text class="header-title">AI 模拟面试</text>
      </view>
      <view class="header-right">
        <text class="job-tag">{{ position }}</text>
        <button size="mini" class="btn-plain" @click="goReport">查看报告</button>
        <text class="clear-icon" @click="clearHistory">重面</text>
      </view>
    </view>

    <!-- 进度 -->
    <view class="progress-bar">
      <view class="progress-meta">
        <text class="progress-label">{{ progressLabel }}</text>
        <text class="progress-stage">{{ progressStage }}</text>
      </view>
      <view class="progress-track">
        <view class="progress-fill" :style="{ width: progressPercent + '%', background: progress.finished ? '#07c160' : '#1989fa' }"></view>
      </view>
    </view>

    <!-- 消息 -->
    <scroll-view scroll-y class="message-list">
      <view
        v-for="msg in messages"
        :key="msg.id"
        class="msg-row"
        :class="msg.role === 'user' ? 'msg-user' : 'msg-ai'"
      >
        <view v-if="msg.role === 'ai'" class="avatar ai-avatar">AI</view>
        <view class="msg-content">
          <view class="bubble" :class="msg.role === 'user' ? 'bubble-user' : 'bubble-ai'">
            {{ msg.content }}
          </view>
        </view>
        <view v-if="msg.role === 'user'" class="avatar user-avatar">我</view>
      </view>
      <view class="list-bottom"></view>
    </scroll-view>

    <!-- 输入 / 报告入口 -->
    <view v-if="!progress.finished" class="input-bar">
      <button class="voice-btn" :class="{ 'voice-recording': recognizing }" @click="onVoiceToggle">
        {{ recognizing ? '⏹' : '🎤' }}
      </button>
      <input
        v-model="inputText"
        class="msg-input"
        type="text"
        placeholder="输入你的回答..."
        confirm-type="send"
        @confirm="sendMessage"
      />
      <button class="btn-send" :loading="sending" :disabled="sending" @click="sendMessage">发送</button>
    </view>

    <view v-else class="footer-bar">
      <button class="btn-primary" @click="goReport">查看评估报告</button>
    </view>
  </view>
</template>

<style scoped>
.ai-chat {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #f7f8fa;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 92rpx;
  padding: 0 24rpx;
  background: #fff;
  border-bottom: 1rpx solid #f2f3f5;
  flex-shrink: 0;
}

.header-left,
.header-right {
  display: flex;
  align-items: center;
}

.header-right {
  gap: 16rpx;
}

.header-title {
  font-size: 32rpx;
  font-weight: 600;
  color: #323233;
}

.job-tag {
  max-width: 160rpx;
  overflow: hidden;
  font-size: 22rpx;
  color: #969799;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.btn-plain {
  font-size: 22rpx;
  color: #1989fa;
  background: #fff;
  border: 1rpx solid #1989fa;
  border-radius: 16rpx;
  padding: 0 16rpx;
  line-height: 48rpx;
  height: 48rpx;
}

.clear-icon {
  font-size: 24rpx;
  color: #969799;
  padding: 0 8rpx;
}

.progress-bar {
  padding: 16rpx 32rpx 20rpx;
  background: #fff;
  border-bottom: 1rpx solid #f2f3f5;
  flex-shrink: 0;
}

.progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12rpx;
  font-size: 24rpx;
}

.progress-label {
  color: #323233;
}

.progress-stage {
  color: #969799;
}

.progress-track {
  height: 12rpx;
  background: #ebedf0;
  border-radius: 8rpx;
  overflow: hidden;
}

.progress-fill {
  height: 100%;
  border-radius: 8rpx;
  transition: width 0.3s;
}

.message-list {
  flex: 1;
  padding: 24rpx;
}

.msg-row {
  display: flex;
  align-items: flex-start;
  gap: 16rpx;
  margin-bottom: 32rpx;
}

.msg-user {
  flex-direction: row-reverse;
}

.msg-content {
  max-width: 75%;
}

.avatar {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64rpx;
  height: 64rpx;
  font-size: 24rpx;
  color: #fff;
  border-radius: 50%;
  flex-shrink: 0;
}

.ai-avatar {
  background: linear-gradient(135deg, #1989fa, #5fb8f5);
}

.user-avatar {
  background: linear-gradient(135deg, #07c160, #5ed38a);
}

.bubble {
  padding: 20rpx 24rpx;
  font-size: 28rpx;
  line-height: 1.6;
  word-break: break-word;
  white-space: pre-wrap;
  border-radius: 24rpx;
}

.bubble-ai {
  color: #323233;
  background: #fff;
  border-top-left-radius: 4rpx;
}

.bubble-user {
  color: #fff;
  background: #1989fa;
  border-top-right-radius: 4rpx;
}

.list-bottom {
  height: 16rpx;
}

.input-bar {
  display: flex;
  align-items: center;
  gap: 16rpx;
  padding: 20rpx 24rpx;
  background: #fff;
  border-top: 1rpx solid #f2f3f5;
  flex-shrink: 0;
}

.voice-btn {
  width: 72rpx;
  height: 72rpx;
  padding: 0;
  border-radius: 50%;
  background: #f2f3f5;
  font-size: 32rpx;
  line-height: 72rpx;
  flex-shrink: 0;
}

.voice-recording {
  background: #fa5151;
  color: #fff;
}

.msg-input {
  flex: 1;
  height: 72rpx;
  padding: 0 24rpx;
  font-size: 28rpx;
  background: #f7f8fa;
  border: 1rpx solid #dcdee0;
  border-radius: 36rpx;
}

.btn-send {
  border-radius: 36rpx;
  background: #1989fa;
  color: #fff;
  font-size: 26rpx;
  height: 72rpx;
  padding: 0 28rpx;
  line-height: 72rpx;
  flex-shrink: 0;
}

.footer-bar {
  padding: 20rpx 24rpx;
  background: #fff;
  border-top: 1rpx solid #f2f3f5;
  flex-shrink: 0;
}

.btn-primary {
  border-radius: 16rpx;
  background: #1989fa;
  color: #fff;
  font-size: 30rpx;
  height: 84rpx;
  line-height: 84rpx;
}
</style>
