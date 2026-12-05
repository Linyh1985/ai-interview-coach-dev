<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { chatWithAIStream, resetSession } from '../utils/ai'
import { showConfirmDialog, showToast } from 'vant'

const router = useRouter()
const route = useRoute()

// 岗位画像由任务1写入 localStorage；若从「岗位推荐」页跳转，也支持 query.position 兜底
const profile = JSON.parse(localStorage.getItem('interview_profile') || 'null')
const queryPosition = route.query && route.query.position
const position =
  (profile && profile.position && profile.position !== '目标岗位'
    ? profile.position
    : '') ||
  queryPosition ||
  '目标岗位'

// 会话 id：任务1解析时生成，保证解析、面试、报告三段数据打通
const SESSION_KEY = 'interview_session_id'
const sessionId = ref(
  localStorage.getItem(SESSION_KEY) || `s-${Date.now()}-${Math.round(Math.random() * 100000)}`,
)
localStorage.setItem(SESSION_KEY, sessionId.value)

const WELCOME =
  '你好，我是本场面试官。今天的提问会围绕你的简历和岗位要求展开，包含技术、项目和行为三类问题，过程中我会根据你的回答继续追问。准备好我们就开始。'

const STORAGE_KEY = 'interview_chat_history'
const savedMessages = localStorage.getItem(STORAGE_KEY)
const messages = ref(savedMessages ? JSON.parse(savedMessages) : [])

const PROGRESS_KEY = 'interview_progress'
const savedProgress = localStorage.getItem(PROGRESS_KEY)
const progress = ref(
  savedProgress
    ? JSON.parse(savedProgress)
    : { index: -1, total: 0, type: '', stage: '', finished: false },
)

const inputText = ref('')
const sending = ref(false)
const messageList = ref(null)

// ----------------------------------------------------------------------
// 多模态行为分析：思考时长 + 回答语速
// ----------------------------------------------------------------------
const METRICS_KEY = 'interview_metrics'
// 面试官抛出问题的时间点，用于计算「思考时长」
let questionAt = 0

// 把一次作答的行为指标按场次存起来，供报告页统计
const saveMetric = (metric) => {
  const raw = JSON.parse(localStorage.getItem(METRICS_KEY) || 'null')
  const store =
    raw && raw.sessionId === sessionId.value
      ? raw
      : { sessionId: sessionId.value, items: [] }
  store.items.push(metric)
  localStorage.setItem(METRICS_KEY, JSON.stringify(store))
}

// ----------------------------------------------------------------------
// 语音输入：浏览器 Web Speech API（H5 兜底）
// 说明：Chrome 的 Web Speech 实际把音频发往 Google 识别节点，国内网络可能
//       不可达；运行时一旦判定不可用（网络/权限/设备），自动降级为纯文字输入，
//       不阻塞面试流程。小程序阶段替换为微信「同声传译」插件（免费）。
// ----------------------------------------------------------------------
const SpeechRecognitionCtor =
  window.SpeechRecognition || window.webkitSpeechRecognition

// 构造函数是否存在（能力初判）；运行时判定不可用后置 false
const speechSupported = ref(Boolean(SpeechRecognitionCtor))
// 运行时确认语音不可用（网络/权限/设备），用于置灰语音按钮
const voiceUnavailable = ref(false)
const micChecked = ref(false) // 是否已成功探测过麦克风

let recognition = null
const listening = ref(false)
let speakStartAt = 0
let voiceThink = null
// 语音结束后待发送的行为指标，由 sendMessage 消费
let pendingVoiceMetric = null
let voiceMode = false
let finalTranscript = '' // 累积最终识别结果（参与发送）
let interimTranscript = '' // 临时结果（仅展示，不参与发送）

// 错误码 → 中文说明 + 是否属于致命不可用
const ERROR_MAP = {
  'not-allowed': { msg: '麦克风权限被拒绝，请在浏览器地址栏允许麦克风后重试', fatal: true },
  'service-not-allowed': { msg: '语音识别服务被禁用，请使用文字输入', fatal: true },
  'audio-capture': { msg: '未检测到麦克风设备，请使用文字输入', fatal: true },
  network: { msg: '语音识别服务网络不可用，已切换为文字输入', fatal: true },
  'no-speech': { msg: '没有听到声音，请再试一次', fatal: false },
  aborted: { msg: '', fatal: false },
  'language-not-supported': { msg: '当前浏览器不支持中文语音识别', fatal: true },
}

// 先探测麦克风设备与权限，成功后立即释放流
const ensureMicrophone = async () => {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    return { ok: false, reason: '当前浏览器不支持麦克风采集' }
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((t) => t.stop())
    return { ok: true }
  } catch (err) {
    const name = err && err.name
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return { ok: false, reason: '麦克风权限被拒绝，请在浏览器设置中开启' }
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError') {
      return { ok: false, reason: '未检测到麦克风设备' }
    }
    return { ok: false, reason: '麦克风启动失败，请检查设备或改用文字输入' }
  }
}

// 每次需要时新建识别实例；一次运行失败后下次可重建，避免复用坏实例
const createRecognition = () => {
  if (!SpeechRecognitionCtor) return null
  const rec = new SpeechRecognitionCtor()
  rec.lang = 'zh-CN'
  rec.interimResults = true
  rec.continuous = false

  rec.onstart = () => {
    listening.value = true
    speakStartAt = Date.now()
    // 从「面试官提问」到「开口说话」的间隔即思考时长
    voiceThink = questionAt
      ? Math.max(1, Math.round((speakStartAt - questionAt) / 1000))
      : null
  }

  // 最终结果与临时结果分离：临时结果只展示，不参与结束发送
  rec.onresult = (event) => {
    let interim = ''
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const res = event.results[i]
      const text = (res[0] && res[0].transcript) || ''
      if (res.isFinal) finalTranscript += text
      else interim += text
    }
    interimTranscript = interim
    inputText.value = (finalTranscript + interimTranscript).trim()
  }

  rec.onerror = (event) => {
    listening.value = false
    voiceMode = false
    const info = ERROR_MAP[event.error] || {
      msg: `语音识别失败：${event.error || '未知错误'}`,
      fatal: false,
    }
    if (info.fatal) {
      voiceUnavailable.value = true
      speechSupported.value = false
    }
    if (info.msg) showToast(info.msg)
  }

  rec.onend = () => {
    listening.value = false
    if (!voiceMode) return
    voiceMode = false

    const text = finalTranscript.trim()
    const duration = Math.max(1, (Date.now() - speakStartAt) / 1000)
    const chars = text.replace(/\s/g, '').length
    // 语速：字/分钟
    const speed = chars ? Math.round((chars / duration) * 60) : null

    pendingVoiceMetric = { think: voiceThink, speed, chars, source: 'voice' }
    finalTranscript = ''
    interimTranscript = ''
    inputText.value = text
    if (text) sendMessage()
  }

  return rec
}

const toggleVoice = async () => {
  if (!speechSupported.value || voiceUnavailable.value) {
    showToast('当前环境不支持语音输入，请使用文字输入')
    return
  }
  if (listening.value) {
    if (recognition) recognition.stop()
    return
  }

  // 首次使用先探测麦克风权限/设备，避免一进页面就弹授权
  if (!micChecked.value) {
    const mic = await ensureMicrophone()
    if (!mic.ok) {
      voiceUnavailable.value = true
      speechSupported.value = false
      showToast(mic.reason)
      return
    }
    micChecked.value = true
  }

  voiceMode = true
  finalTranscript = ''
  interimTranscript = ''
  inputText.value = ''
  recognition = createRecognition()
  if (!recognition) {
    voiceMode = false
    speechSupported.value = false
    showToast('当前环境不支持语音输入，请使用文字输入')
    return
  }
  try {
    recognition.start()
  } catch (error) {
    voiceMode = false
    showToast('语音识别启动失败，请使用文字输入')
  }
}

// ----------------------------------------------------------------------
// 进度
// ----------------------------------------------------------------------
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

watch(
  messages,
  (newVal) => localStorage.setItem(STORAGE_KEY, JSON.stringify(newVal)),
  { deep: true },
)

watch(
  progress,
  (newVal) => localStorage.setItem(PROGRESS_KEY, JSON.stringify(newVal)),
  { deep: true },
)

let msgId = 0
const addMessage = (role, content) => {
  messages.value.push({ id: ++msgId, role, content })
  nextTick(scrollToBottom)
}

const scrollToBottom = () => {
  const el = messageList.value
  if (el) el.scrollTop = el.scrollHeight
}

// 流式增量密集到达，滚动做轻量节流，避免每个字都触发一次重排
let scrollTimer = 0
const scrollSoon = () => {
  if (scrollTimer) return
  scrollTimer = setTimeout(() => {
    scrollTimer = 0
    scrollToBottom()
  }, 80)
}

const sendMessage = async () => {
  const text = inputText.value.trim()
  if (!text || sending.value || progress.value.finished) return

  // 记录本次作答的行为数据：语音走识别结果，文字输入只算思考时长
  const metric = pendingVoiceMetric || {
    think: questionAt ? Math.max(1, Math.round((Date.now() - questionAt) / 1000)) : null,
    speed: null,
    chars: text.replace(/\s/g, '').length,
    source: 'text',
  }
  pendingVoiceMetric = null
  saveMetric(metric)

  const voiceTag =
    metric.source === 'voice'
      ? `（语音作答：思考 ${metric.think ?? '-'} 秒，语速 ${metric.speed ?? '-'} 字/分）`
      : ''
  addMessage('user', voiceTag ? `${text}\n${voiceTag}` : text)

  inputText.value = ''
  sending.value = true

  // 流式占位：先放一条空消息，收到增量就地填充，不用等整段生成完
  const aiIndex = messages.value.length
  messages.value.push({ id: ++msgId, role: 'ai', content: '', loading: true })
  nextTick(scrollToBottom)

  try {
    const res = await chatWithAIStream(
      { sessionId: sessionId.value, message: text },
      {
        // 进度条随决策结果同步，不等正文结束
        onMeta: (meta) => {
          progress.value = {
            index: meta.index,
            total: meta.total,
            type: meta.type,
            stage: meta.stage,
            finished: meta.finished,
          }
        },
        onDelta: (piece, full) => {
          messages.value[aiIndex].content = full
          messages.value[aiIndex].loading = false
          scrollSoon()
        },
      },
    )
    messages.value[aiIndex].content = res.content
    messages.value[aiIndex].loading = false
    progress.value = {
      index: res.index,
      total: res.total,
      type: res.type,
      stage: res.stage,
      finished: res.finished,
    }
    // 面试官刚问完，重新计时
    questionAt = res.finished ? 0 : Date.now()
  } catch (error) {
    messages.value[aiIndex].content = error.message || 'AI 服务暂时不可用，请稍后再试~'
    messages.value[aiIndex].loading = false
  } finally {
    sending.value = false
    nextTick(scrollToBottom)
  }
}

const goReport = () => router.push('/report')

// 清空记录：前端 + 后端会话一起重置
const clearHistory = () => {
  showConfirmDialog({
    title: '重新面试',
    message: '将清空本场对话并从头开始，确定吗？',
  })
    .then(async () => {
      await resetSession(sessionId.value)
      sessionId.value = `s-${Date.now()}-${Math.round(Math.random() * 100000)}`
      localStorage.setItem(SESSION_KEY, sessionId.value)
      messages.value = []
      localStorage.removeItem(STORAGE_KEY)
      localStorage.removeItem(METRICS_KEY)
      progress.value = { index: -1, total: 0, type: '', stage: '', finished: false }
      localStorage.removeItem(PROGRESS_KEY)
      questionAt = 0
      addMessage('ai', WELCOME)
      showToast('已重新开始')
    })
    .catch(() => {})
}

onMounted(() => {
  if (messages.value.length === 0) addMessage('ai', WELCOME)

  // 语音实例懒加载，首次点击语音按钮时再创建；浏览器不支持则提示降级为文字
  if (!speechSupported.value) {
    showToast('当前环境不支持语音输入，已切换为文字模式')
  }
})
</script>

<template>
  <div class="ai-chat">
    <!-- 顶部 -->
    <div class="header">
      <div class="header-left">
        <van-icon name="chat-o" class="header-icon" />
        <span class="header-title">AI 模拟面试</span>
      </div>
      <div class="header-right">
        <span class="job-tag">{{ position }}</span>
        <van-button size="mini" type="primary" plain @click="goReport">查看报告</van-button>
        <van-icon name="replay" class="clear-icon" @click="clearHistory" />
      </div>
    </div>

    <!-- 进度 -->
    <div class="progress-bar">
      <div class="progress-meta">
        <span class="progress-label">{{ progressLabel }}</span>
        <span class="progress-stage">{{ progressStage }}</span>
      </div>
      <van-progress
        :percentage="progressPercent"
        :stroke-width="6"
        :show-pivot="false"
        :color="progress.finished ? '#07c160' : '#1989fa'"
      />
    </div>

    <!-- 消息 -->
    <div ref="messageList" class="message-list">
      <div
        v-for="msg in messages"
        :key="msg.id"
        class="msg-row"
        :class="msg.role === 'user' ? 'msg-user' : 'msg-ai'"
      >
        <div v-if="msg.role === 'ai'" class="avatar ai-avatar">AI</div>
        <div class="msg-content">
          <div class="bubble" :class="msg.role === 'user' ? 'bubble-user' : 'bubble-ai'">
            {{ msg.content || (msg.loading ? '正在思考中...' : '') }}
          </div>
        </div>
        <div v-if="msg.role === 'user'" class="avatar user-avatar">我</div>
      </div>
    </div>

    <!-- 输入 / 报告入口 -->
    <div v-if="!progress.finished" class="input-bar">
      <van-button
        v-if="speechSupported && !voiceUnavailable"
        class="voice-btn"
        size="small"
        :type="listening ? 'danger' : 'default'"
        :icon="listening ? 'pause-circle-o' : 'volume-o'"
        @click="toggleVoice"
      />
      <input
        v-model="inputText"
        class="msg-input"
        type="text"
        :placeholder="listening ? '正在聆听，请说话...' : '输入你的回答...'"
        @keyup.enter="sendMessage"
      />
      <van-button type="primary" size="small" :loading="sending" @click="sendMessage">
        发送
      </van-button>
    </div>

    <div v-else class="footer-bar">
      <van-button block type="primary" @click="goReport">查看评估报告</van-button>
    </div>
  </div>
</template>

<style scoped>
.ai-chat {
  display: flex;
  flex-direction: column;
  height: calc(100vh - 50px);
  background: #f7f8fa;
}

/* 头部 */
.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  height: 46px;
  padding: 0 12px;
  background: #fff;
  border-bottom: 1px solid #f2f3f5;
  flex-shrink: 0;
}

.header-left,
.header-right {
  display: flex;
  align-items: center;
}

.header-right {
  gap: 8px;
}

.header-icon {
  font-size: 20px;
  color: #1989fa;
}

.header-title {
  margin-left: 8px;
  font-size: 16px;
  font-weight: 600;
}

.job-tag {
  max-width: 72px;
  overflow: hidden;
  font-size: 12px;
  color: #969799;
  white-space: nowrap;
  text-overflow: ellipsis;
}

@media (max-width: 359px) {
  .job-tag {
    display: none;
  }
}

.clear-icon {
  font-size: 18px;
  color: #969799;
  cursor: pointer;
}

/* 进度 */
.progress-bar {
  padding: 8px 16px 10px;
  background: #fff;
  border-bottom: 1px solid #f2f3f5;
  flex-shrink: 0;
}

.progress-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 6px;
  font-size: 12px;
}

.progress-label {
  color: #323233;
}

.progress-stage {
  color: #969799;
}

/* 消息 */
.message-list {
  flex: 1;
  overflow-y: auto;
  padding: 12px;
}

.msg-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 16px;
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
  width: 32px;
  height: 32px;
  font-size: 12px;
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
  padding: 10px 12px;
  font-size: 14px;
  line-height: 1.5;
  word-break: break-word;
  white-space: pre-wrap;
  border-radius: 12px;
}

.bubble-ai {
  color: #323233;
  background: #fff;
  border-top-left-radius: 2px;
}

.bubble-user {
  color: #fff;
  background: #1989fa;
  border-top-right-radius: 2px;
}

/* 输入 */
.input-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: #fff;
  border-top: 1px solid #f2f3f5;
  flex-shrink: 0;
}

.voice-btn {
  width: 36px;
  height: 36px;
  padding: 0;
  border-radius: 50%;
}

.msg-input {
  flex: 1;
  height: 36px;
  padding: 0 12px;
  font-size: 14px;
  background: #f7f8fa;
  border: 1px solid #dcdee0;
  border-radius: 18px;
  outline: none;
}

.msg-input:focus {
  background: #fff;
  border-color: #1989fa;
}

.footer-bar {
  padding: 10px 12px;
  background: #fff;
  border-top: 1px solid #f2f3f5;
  flex-shrink: 0;
}

.footer-bar :deep(.van-button) {
  border-radius: 10px;
}

.input-bar :deep(.van-button) {
  border-radius: 18px;
}
</style>
