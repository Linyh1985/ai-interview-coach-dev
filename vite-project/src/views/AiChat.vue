<script setup>
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import { chatWithAIStream, endInterview, resetSession, transcribeAudio } from '../utils/ai'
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
const inputEl = ref(null)
const DRAFT_KEY = 'interview_answer_draft'

// 输入框自适应高度：1 行起步、最多 5 行左右，再长就在框内滚动，避免占满屏幕
const autoGrow = () => {
  const el = inputEl.value
  if (!el) return
  el.style.height = '36px'
  el.style.height = `${Math.min(110, Math.max(36, el.scrollHeight))}px`
}

// 草稿按会话隔离：切页、误触底部导航都不会把已输入的内容弄丢
try {
  const saved = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null')
  if (saved && saved.sid === sessionId.value && saved.text) inputText.value = saved.text
} catch (e) {
  // 草稿损坏就当没有
}

// ----------------------------------------------------------------------
// 限时模式（阶段五 5.4）
// 参数由后端在 /api/interview/start 下发，前端不写死秒数；training 模式全 0 表示不启用。
// 超时行为：已输入内容自动提交；一个字没写就提交占位说明，保证流程能进下一题。
// 并发保护：sending 为真时不再触发第二次提交，避免「手点发送 + 超时」双提交同一题。
// ----------------------------------------------------------------------
const interviewMode = localStorage.getItem('interview_mode') || 'training'
const timingCfg = JSON.parse(localStorage.getItem('interview_timing') || '{}') || {}
const limitEnabled = interviewMode === 'real' && Number(timingCfg.answerSec) > 0
const answerLimitSec = Number(timingCfg.answerSec) || 120
const followLimitSec = Number(timingCfg.followUpSec) || 60
// 整场上限（默认 25 分钟）与开考前的准备时间（默认 30 秒，可跳过）
const totalLimitSec = Number(timingCfg.totalSec) || 0
const prepareLimitSec = Number(timingCfg.prepareSec) || 0

const remainSec = ref(0)
const timerRunning = ref(false)
let tickTimer = null

const remainText = computed(() => {
  const s = Math.max(0, remainSec.value)
  const m = Math.floor(s / 60)
  const r = s % 60
  return `${m}:${String(r).padStart(2, '0')}`
})
const timerDanger = computed(() => remainSec.value > 0 && remainSec.value <= 15)

const stopTimer = () => {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
  timerRunning.value = false
}

// 超时自动提交：有内容原样提交，没内容提交占位说明，让面试继续推进
const autoSubmit = () => {
  if (sending.value || progress.value.finished) return
  if (!inputText.value.trim()) {
    inputText.value = '（本题超时，未作答，跳过）'
  }
  showToast('作答超时，已自动提交')
  sendMessage()
}

const startTimer = (seconds) => {
  stopTimer()
  if (!limitEnabled || progress.value.finished || sessionExpired.value) {
    remainSec.value = 0
    return
  }
  const total = Number(seconds) > 0 ? Number(seconds) : answerLimitSec
  remainSec.value = total
  timerRunning.value = true
  tickTimer = setInterval(() => {
    remainSec.value -= 1
    if (remainSec.value <= 0) {
      stopTimer()
      autoSubmit()
    }
  }, 1000)
}

// ----------------------------------------------------------------------
// 整场上限 + 开考前准备（阶段五补完）
// 整场用「截止时间戳」而不是逐秒递减，刷新页面也不会把时间重置
// ----------------------------------------------------------------------
const DEADLINE_KEY = 'interview_deadline'
const sessionRemain = ref(0)
const sessionRunning = ref(false)
const sessionExpired = ref(false)
const prepareRemain = ref(0)
const preparing = ref(false)
let sessionTimer = null
let prepareTimer = null

const sessionText = computed(() => {
  const s = Math.max(0, sessionRemain.value)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
})
const sessionDanger = computed(() => sessionRunning.value && sessionRemain.value > 0 && sessionRemain.value <= 60)

const stopSessionTimer = () => {
  if (sessionTimer) { clearInterval(sessionTimer); sessionTimer = null }
  sessionRunning.value = false
}

const endSessionNow = async (reason) => {
  if (sessionExpired.value) return
  sessionExpired.value = true
  stopSessionTimer()
  stopTimer()
  stopPrepare()
  // 正在作答的内容先提交，别白白丢掉
  // 正在作答的内容先提交，别白白丢掉（这是整场结束后唯一允许的一次提交）
  if (inputText.value.trim() && !sending.value && !progress.value.finished) {
    await sendMessage({ allowAfterEnd: true })
  }
  try {
    await endInterview(sessionId.value)
  } catch (e) { /* 后端打不通也不挡用户看报告 */ }
  progress.value = { ...progress.value, finished: true }
  localStorage.removeItem(DEADLINE_KEY)
  showToast(reason || '整场时间到，已结束')
}

const startSessionTimer = () => {
  if (!limitEnabled || totalLimitSec <= 0 || progress.value.finished || sessionExpired.value) return
  let deadline = Number(localStorage.getItem(DEADLINE_KEY) || 0)
  if (!deadline || deadline < Date.now() - totalLimitSec * 1000) {
    deadline = Date.now() + totalLimitSec * 1000
    localStorage.setItem(DEADLINE_KEY, String(deadline))
  }
  const tick = () => {
    sessionRemain.value = Math.max(0, Math.round((deadline - Date.now()) / 1000))
    if (sessionRemain.value <= 0) endSessionNow('整场时间到，已结束并生成报告')
  }
  stopSessionTimer()
  tick()
  sessionRunning.value = true
  sessionTimer = setInterval(tick, 1000)
}

const stopPrepare = () => {
  if (prepareTimer) { clearInterval(prepareTimer); prepareTimer = null }
  preparing.value = false
}

// 准备阶段结束/被跳过 → 自动向面试官要第一题（用户不用先打一句话）
const beginInterview = () => {
  stopPrepare()
  prepareRemain.value = 0
  if (progress.value.index >= 0 || sending.value) return
  sendMessage({ silent: true, text: '准备好了，开始吧' })
}

const startPrepare = (seconds) => {
  if (!limitEnabled || !(seconds > 0)) { beginInterview(); return }
  prepareRemain.value = Number(seconds)
  preparing.value = true
  prepareTimer = setInterval(() => {
    prepareRemain.value -= 1
    if (prepareRemain.value <= 0) beginInterview()
  }, 1000)
}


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
// 面试官语音播报：浏览器 speechSynthesis，纯前端能力，不依赖后端与网络。
// 默认开启，用户可随时关掉恢复纯文字；浏览器不支持时按钮不出现，不影响流程。
// ----------------------------------------------------------------------
const TTS_KEY = 'interview_tts_enabled'
const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window
const ttsEnabled = ref(ttsSupported && localStorage.getItem(TTS_KEY) !== 'false')

const stopSpeaking = () => {
  if (!ttsSupported) return
  window.speechSynthesis.cancel()
}

// 只播报面试官的话；用户开始答题或切换页面时立刻打断，避免和自己说话叠音
const speak = (text) => {
  if (!ttsSupported || !ttsEnabled.value) return
  const content = (text || '').trim()
  if (!content) return
  stopSpeaking()
  const utter = new SpeechSynthesisUtterance(content)
  utter.lang = 'zh-CN'
  utter.rate = 1.05
  window.speechSynthesis.speak(utter)
}

const toggleTts = () => {
  if (!ttsSupported) {
    showToast('当前浏览器不支持语音播报，请继续使用文字')
    return
  }
  ttsEnabled.value = !ttsEnabled.value
  localStorage.setItem(TTS_KEY, ttsEnabled.value ? 'true' : 'false')
  if (!ttsEnabled.value) stopSpeaking()
  showToast(ttsEnabled.value ? '已开启提问播报' : '已关闭提问播报')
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

// 连续识别状态：人说话本来就会停顿，但浏览器一停就收工。
// 这里靠「自动接续」在浏览器自己 onend 之后重建实例继续录，文本持续累加。
let recSoftStop = false // 用户已点「结束录音」：不再自动接续
let recRestartCount = 0 // 本轮自动接续次数（防死循环）
let recRestartTimer = 0 // 接续定时器
let voiceStartedAt = 0 // 本轮真正开口的时间，只在首次 onstart 记一次
let recSeq = 0 // 识别实例自增序号
let recLiveId = 0 // 当前有效实例的序号，旧实例的迟到事件一律丢弃

// ----------------------------------------------------------------------
// 录音上传（按住说话 → 松手 → 回放/重录 → 发送）
// 音频交给后端转写，后端未配置 ASR 或调用失败时回退到浏览器识别结果；
// 两者都拿不到文字就提示改用文字输入，不让语音卡住答题。
// ----------------------------------------------------------------------
let mediaRecorder = null
let mediaChunks = []
let recordStartAt = 0
let pendingBlob = null
let pendingUrl = ''
let holdMode = false // 按住说话流程，识别结束后不自动发送
const recording = ref(false)
const sendingAudio = ref(false)
const pendingAudio = ref(null)
const recSupported =
  typeof window !== 'undefined' &&
  typeof window.MediaRecorder !== 'undefined' &&
  Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)
let speakStartAt = 0
let voiceThink = null
// 停顿观测：两次识别结果之间的静默时长超过阈值即记一次停顿
let lastResultAt = 0
let pauseCount = 0
let pauseMs = 0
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

// 收尾：把定稿文本和还没定稿的临时结果合并，算行为指标，再交给发送/回放链路
const finalizeVoice = () => {
  if (!voiceMode) return
  voiceMode = false

  // 临时结果也并进来，否则最后半句必丢（这就是「只录到一些字」的直接原因）
  const text = (finalTranscript + interimTranscript).trim()
  // 语速用真实录音时长做分母；识别早早结束时按识别时长算会虚高
  const duration = Math.max(
    1,
    holdMode && recordStartAt
      ? (Date.now() - recordStartAt) / 1000
      : (Date.now() - speakStartAt) / 1000,
  )
  const chars = text.replace(/\s/g, '').length
  const speed = chars ? Math.round((chars / duration) * 60) : null
  const fillers = (text.match(/[嗯呃额唔啊]/g) || []).length

  pendingVoiceMetric = {
    think: voiceThink,
    speed,
    chars,
    durationSec: Number(duration.toFixed(1)),
    pauses: pauseCount,
    pauseSec: Math.round(pauseMs / 1000),
    fillers,
    source: 'voice',
  }
  finalTranscript = ''
  interimTranscript = ''
  inputText.value = text
  // 录音流程不自动发送：先回放确认，避免把误识别的半句话直接发出去
  if (holdMode) {
    holdTranscript = text
    if (pendingAudio.value) pendingAudio.value.transcript = text
    return
  }
  if (text) sendMessage()
}

// 自动接续：浏览器连续识别仍可能因长停顿/抖动自己结束，这里重建实例接着录
const scheduleRestart = () => {
  if (recSoftStop || !recording.value || !SpeechRecognitionCtor) return
  if (recRestartTimer) return
  if (recRestartCount >= 6) {
    // 接续到头就正常收尾，已收到的文本不丢
    finalizeVoice()
    return
  }
  recRestartTimer = setTimeout(() => {
    recRestartTimer = 0
    if (recSoftStop || !recording.value) return
    // 换实例前先把上一段还没定稿的临时结果并入定稿：否则新实例的结果会把它覆盖，
    // 表现就是「每 60 秒断一次、断点前后的半句丢掉」
    if (interimTranscript) {
      finalTranscript += interimTranscript
      interimTranscript = ''
    }
    recRestartCount += 1
    try {
      recognition = createRecognition()
      recognition.start()
    } catch (e) {
      // 接续失败：让用户手动点结束，已收到的文本仍然保留
    }
  }, 300)
}

// 每次需要时新建识别实例；一次运行失败后下次可重建，避免复用坏实例
const createRecognition = () => {
  if (!SpeechRecognitionCtor) return null
  const rec = new SpeechRecognitionCtor()
  // 实例令牌：自动接续会不断新建实例，旧实例可能迟到触发 onend/onerror，
  // 没有这个令牌就会出现「重复收尾」「莫名重启」，社区里踩过的坑。
  const selfId = (recSeq += 1)
  recLiveId = selfId
  rec.lang = 'zh-CN'
  rec.interimResults = true
  // 录音作答走连续识别：中间停顿不再立刻收工。
  // 纯「点击说话」路径没有结束按钮，保持单次识别，避免一直不发送。
  rec.continuous = Boolean(recording.value)

  rec.onstart = () => {
    if (selfId !== recLiveId) return
    listening.value = true
    // 自动接续会再次触发 onstart：思考时长与停顿统计只认本轮第一次开口
    if (voiceStartedAt) return
    voiceStartedAt = Date.now()
    speakStartAt = voiceStartedAt
    lastResultAt = 0
    pauseCount = 0
    pauseMs = 0
    // 从「面试官提问」到「开口说话」的间隔即思考时长
    voiceThink = questionAt
      ? Math.max(1, Math.round((speakStartAt - questionAt) / 1000))
      : null
  }

  // 最终结果与临时结果分离：临时结果只展示，不参与结束发送
  rec.onresult = (event) => {
    if (selfId !== recLiveId) return
    // 停顿：与上一次识别结果的间隔超过 1.5 秒，记一次可感知的卡顿
    const now = Date.now()
    if (lastResultAt && now - lastResultAt > 1500) {
      pauseCount += 1
      pauseMs += now - lastResultAt
    }
    lastResultAt = now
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
    if (selfId !== recLiveId) return
    listening.value = false
    const errName = (event && event.error) || ''
    // 停顿导致的「没听到声音」和被系统打断都不算失败：录音还在就接续识别
    if (recording.value && !recSoftStop && (errName === 'no-speech' || errName === 'aborted')) {
      scheduleRestart()
      return
    }
    voiceMode = false
    const info = ERROR_MAP[errName] || {
      msg: `语音识别失败：${errName || '未知错误'}`,
      fatal: false,
    }
    if (info.fatal) {
      voiceUnavailable.value = true
      speechSupported.value = false
    }
    if (info.msg) showToast(info.msg)
  }

  rec.onend = () => {
    if (selfId !== recLiveId) return
    listening.value = false
    if (!voiceMode) return
    // 录音还没结束：是浏览器自己断的（停顿/静默/抖动），接续识别而不是收工
    if (recording.value && !recSoftStop) {
      scheduleRestart()
      return
    }
    finalizeVoice()
  }

  return rec
}

// 启动浏览器识别：语音链路与录音链路共用，作为后端转写不可用时的兜底文本源
const startRecognition = () => {
  voiceMode = true
  recSoftStop = false
  recRestartCount = 0
  voiceStartedAt = 0
  if (recRestartTimer) {
    clearTimeout(recRestartTimer)
    recRestartTimer = 0
  }
  finalTranscript = ''
  interimTranscript = ''
  inputText.value = ''
  // 开始作答就掐断播报，否则麦克风会把面试官的声音一起录进去
  stopSpeaking()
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

// 麦克风权限探测：首次使用才弹授权，失败即置灰语音入口
const ensureVoiceReady = async () => {
  if (micChecked.value) return true
  const mic = await ensureMicrophone()
  if (!mic.ok) {
    voiceUnavailable.value = true
    speechSupported.value = false
    showToast(mic.reason)
    return false
  }
  micChecked.value = true
  return true
}

// 点击式语音输入：录音能力不可用时保留，保证低端浏览器仍能答题
const toggleVoice = async () => {
  if (!speechSupported.value || voiceUnavailable.value) {
    showToast('当前环境不支持语音输入，请使用文字输入')
    return
  }
  if (listening.value) {
    recSoftStop = true
    if (recognition) recognition.stop()
    return
  }
  if (!(await ensureVoiceReady())) return
  holdMode = false
  startRecognition()
}

// ----------------------------------------------------------------------
// 录音作答：点一下开始，再点一下结束（替代原「按住说话」）
// 原实现依赖长按手势，手机浏览器会把这个手势据为己有——长按超过 500ms 就弹出
// 「选择复制 / 标记广告 / 页面内查找」，那是浏览器自身菜单，网页层拦不干净。
// 改成点击式后，手势链条里没有长按，问题从根上消失；同时保留一层长按拦截
// （禁选中、禁 iOS 长按菜单、屏蔽 contextmenu），用户习惯性长按也不会把菜单唤出来。
// ----------------------------------------------------------------------
let recordStarting = false // 麦克风授权/启动中的并发保护，防止连点两下开两个录音
let cancelStart = false // 启动途中再点一次按钮＝取消，别让录音在用户不知情时开始
let armToken = 0 // 每次启动递增；授权返回时 token 变了说明用户已取消或离开页面
const MAX_RECORD_SEC = 120 // 兜底：单段最长 2 分钟，避免锁屏后一直录下去
let autoStopTimer = 0
const recSeconds = ref(0) // 录音计时，给按钮显示
let recTick = 0
let holdTranscript = '' // 录音链路的识别文本，松手后补进回放条

const stopTick = () => {
  if (recTick) {
    clearInterval(recTick)
    recTick = 0
  }
}

const clearAutoStop = () => {
  if (autoStopTimer) {
    clearTimeout(autoStopTimer)
    autoStopTimer = 0
  }
}

const startRecording = async () => {
  if (recording.value || sendingAudio.value || progress.value.finished) return
  if (!recSupported) {
    showToast('当前浏览器不支持录音上传，请使用语音输入按钮或文字作答')
    return
  }
  if (recordStarting) return
  recordStarting = true
  cancelStart = false
  armToken += 1
  const token = armToken
  try {
    if (!(await ensureVoiceReady())) return
    if (cancelStart || token !== armToken) return
    holdMode = true
    clearPendingAudio()
    mediaChunks = []
    holdTranscript = ''
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (token !== armToken || cancelStart) {
      // 授权期间用户已取消或离开页面：立刻释放麦克风，不留后台录音
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'].find(
      (t) => window.MediaRecorder.isTypeSupported && window.MediaRecorder.isTypeSupported(t),
    )
    mediaRecorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size) mediaChunks.push(e.data)
    }
    mediaRecorder.start()
    recordStartAt = Date.now()
    recording.value = true
    recSeconds.value = 0
    const t0 = recordStartAt
    stopTick()
    recTick = setInterval(() => {
      recSeconds.value = Math.floor((Date.now() - t0) / 1000)
    }, 500)
    startRecognition()

    clearAutoStop()
    autoStopTimer = setTimeout(() => {
      if (recording.value) {
        showToast(`单段录音最长 ${MAX_RECORD_SEC} 秒，已自动结束`)
        stopRecording()
      }
    }, MAX_RECORD_SEC * 1000)
  } catch (error) {
    recording.value = false
    holdMode = false
    showToast('录音启动失败，请改用文字输入')
  } finally {
    recordStarting = false
  }
}

const stopRecording = () => {
  clearAutoStop()
  stopTick()
  if (!recording.value) return
  recording.value = false
  const duration = Math.max(1, (Date.now() - recordStartAt) / 1000)
  const mr = mediaRecorder
  mediaRecorder = null
  if (recognition) {
    recSoftStop = true
    if (recRestartTimer) {
      clearTimeout(recRestartTimer)
      recRestartTimer = 0
    }
    try { recognition.stop() } catch (e) { /* 已停止 */ }
  }
  // 兜底：实例已经 inactive 时不会再触发 onend，这里补一次收尾，避免文本丢了
  if (voiceMode) {
    setTimeout(() => { if (voiceMode) finalizeVoice() }, 1500)
  }
  if (!mr || mr.state === 'inactive') return

  // 关麦在 onstop 里做，确保最后一段数据已经进 chunks
  mr.onstop = () => {
    mr.stream.getTracks().forEach((t) => t.stop())
    const blob = new Blob(mediaChunks, { type: mr.mimeType || 'audio/webm' })
    mediaChunks = []
    if (blob.size < 1024 || duration < 0.8) {
      showToast('录音太短，请说完一句再点结束')
      return
    }
    pendingBlob = blob
    if (pendingUrl) URL.revokeObjectURL(pendingUrl)
    pendingUrl = URL.createObjectURL(blob)
    pendingAudio.value = {
      url: pendingUrl,
      duration: Math.round(duration),
      // 识别结果可能比录音晚到，这里带上已收到的部分；后续到达的由 onend 补写
      transcript: holdTranscript || '',
    }
  }
  mr.stop()
}

const toggleRecord = () => {
  if (recording.value) {
    stopRecording()
    return
  }
  // 还在等麦克风授权：再点一次就当取消，避免「点了没反应，过两秒自己开始录」
  if (recordStarting) {
    cancelStart = true
    return
  }
  startRecording()
}

// 录音计时显示 0:07
const recClock = computed(() => {
  const s = recSeconds.value
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
})

// 兜底拦截：部分国产浏览器会把长按判定成「标记广告 / 页面内查找」，
// CSS 之外再挂一个捕获阶段的 contextmenu 拦截，尽量把菜单按住不让它冒出来。
const blockLongPress = (e) => {
  e.preventDefault()
  return false
}

const clearPendingAudio = () => {
  pendingAudio.value = null
  pendingBlob = null
  if (pendingUrl) {
    URL.revokeObjectURL(pendingUrl)
    pendingUrl = ''
  }
  inputText.value = ''
  pendingVoiceMetric = null
}

// 发送录音：先向后端要转写文本，拿不到就用浏览器识别结果，两者都空则提示重录
const sendPendingAudio = async () => {
  if (!pendingAudio.value || sendingAudio.value) return
  sendingAudio.value = true
  try {
    let text = ''
    try {
      const res = await transcribeAudio(pendingBlob, 'answer.webm')
      text = (res && res.text) || ''
    } catch (error) {
      // 接口异常属于预期内降级路径，静默回退到浏览器识别结果
      text = ''
    }
    if (!text) text = (pendingAudio.value.transcript || inputText.value || '').trim()
    if (!text) {
      showToast('没识别到内容，请重录或改用文字输入')
      return
    }
    inputText.value = text
    pendingAudio.value = null
    pendingBlob = null
    if (pendingUrl) {
      URL.revokeObjectURL(pendingUrl)
      pendingUrl = ''
    }
    await sendMessage()
  } finally {
    sendingAudio.value = false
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

// 输入内容实时落草稿 + 每次变化后重算输入框高度
watch(inputText, (val) => {
  if (val && val.trim()) {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({ sid: sessionId.value, text: val }))
  } else {
    localStorage.removeItem(DRAFT_KEY)
  }
  nextTick(autoGrow)
})

// 误触底部「开考」会直接路由跳走：有草稿 / 正在录音 / 正在生成时先确认，
// 草稿已自动保存，确认离开也不会丢内容
onBeforeRouteLeave(async (to, from, next) => {
  const busy = sending.value || recording.value
  if (!inputText.value.trim() && !busy) {
    next()
    return
  }
  try {
    await showConfirmDialog({
      title: '还没发送',
      message: busy
        ? '这一题的作答还在进行，离开会中断当前流程（已输入内容会保存为草稿），确定离开吗？'
        : '输入框里还有内容，离开后会保存为草稿，确定离开吗？',
      confirmButtonText: '离开',
      cancelButtonText: '继续作答',
    })
    if (recording.value) stopRecording()
    next()
  } catch (e) {
    next(false)
  }
})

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

const sendMessage = async (opts = {}) => {
  const silent = Boolean(opts && opts.silent)
  const allowAfterEnd = Boolean(opts && opts.allowAfterEnd)
  const raw = opts && opts.text !== undefined ? String(opts.text) : inputText.value
  const text = raw.trim()
  if (!text || sending.value || progress.value.finished) return
  if (sessionExpired.value && !allowAfterEnd) return

  // 提交即停表；等面试官回复后再按「新题/追问」重新起表
  const prevIndex = progress.value.index
  stopTimer()

  // 自动开场那句只是向面试官要第一题：不进对话、不计行为指标，但 metric 仍要传（后端接口需要）
  const metric = pendingVoiceMetric || {
    think: questionAt ? Math.max(1, Math.round((Date.now() - questionAt) / 1000)) : null,
    speed: null,
    chars: text.replace(/\s/g, '').length,
    source: 'text',
  }
  pendingVoiceMetric = null

  if (!silent) {
    saveMetric(metric)

    const voiceTag =
      metric.source === 'voice'
        ? `（语音作答：思考 ${metric.think ?? '-'} 秒，语速 ${metric.speed ?? '-'} 字/分）`
        : ''
    addMessage('user', voiceTag ? `${text}\n${voiceTag}` : text)
  }

  inputText.value = ''
  sending.value = true

  // 流式占位：先放一条空消息，收到增量就地填充，不用等整段生成完
  const aiIndex = messages.value.length
  messages.value.push({ id: ++msgId, role: 'ai', content: '', loading: true })
  nextTick(scrollToBottom)

  // 看门狗定时器放在 try 外，finally 里才能清掉
  let idleTimer = 0
  try {
    // 本轮流式请求的控制器：离开页面或点「停止」时中止，避免连接一直占着线上实例
    const ctrl = new AbortController()
    activeAbort = ctrl
    // 看门狗：45 秒没有任何增量就主动收尾。否则请求一直挂着、sending 永远是 true，
    // 输入框看着还在，点发送却没反应——用户感知就是「对话框锁死」。
    const touchIdle = () => {
      if (idleTimer) clearTimeout(idleTimer)
      idleTimer = setTimeout(() => {
        showToast('响应超时，已停止等待，可以重新发送')
        try { ctrl.abort() } catch (e) { /* 已结束 */ }
      }, 45000)
    }
    touchIdle()
    const res = await chatWithAIStream(
      {
        sessionId: sessionId.value,
        message: text,
        // 只上报原始观测值（录音时长、停顿次数与累计停顿）；语速与填充词
        // 密度由服务端从同一条回答文本重新计算，前端传不进分数
        metric:
          metric.source === 'voice'
            ? {
                durationSec: metric.durationSec,
                pauses: metric.pauses,
                pauseSec: metric.pauseSec,
              }
            : undefined,
      },
      {
        // 进度条随决策结果同步，不等正文结束
        onMeta: (meta) => {
          touchIdle()
          progress.value = {
            index: meta.index,
            total: meta.total,
            type: meta.type,
            stage: meta.stage,
            finished: meta.finished,
          }
        },
        onDelta: (piece, full) => {
          touchIdle()
          messages.value[aiIndex].content = full
          messages.value[aiIndex].loading = false
          scrollSoon()
        },
      },
      { signal: ctrl.signal },
    )
    messages.value[aiIndex].content = res.content
    messages.value[aiIndex].loading = false
    // 面试官提问落定后再播报，避免边流式边念造成断句错乱
    speak(res.content)
    progress.value = {
      index: res.index,
      total: res.total,
      type: res.type,
      stage: res.stage,
      // 整场已结束时，迟到的回复不能把 finished 改回 false
      finished: res.finished || sessionExpired.value,
    }
    // 面试官刚问完，重新计时
    questionAt = res.finished ? 0 : Date.now()
    // 题号没变说明这是追问：追问时限更短；新题给完整作答时间
    if (res.finished) {
      stopTimer()
      stopSessionTimer()
    } else {
      startTimer(res.index === prevIndex ? followLimitSec : answerLimitSec)
      // 首题到达时开始算整场时间
      if (!sessionRunning.value) startSessionTimer()
    }
  } catch (error) {
    // 主动中止（切页 / 关闭标签）不算错误，不往对话里塞红字
    if (error && (error.name === 'AbortError' || /aborted/i.test(error.message || ''))) {
      messages.value[aiIndex].loading = false
      return
    }
    messages.value[aiIndex].content = error.message || 'AI 服务暂时不可用，请稍后再试~'
    messages.value[aiIndex].loading = false
    // 请求失败不没收作答机会：重新起表，让候选人可以再发一次
    startTimer(answerLimitSec)
  } finally {
    if (idleTimer) clearTimeout(idleTimer)
    sending.value = false
    nextTick(scrollToBottom)
  }
}

// 用户主动停止生成：中止流式请求，已收到的内容保留
const stopSending = () => {
  if (!sending.value) return
  try {
    if (activeAbort) activeAbort.abort()
  } catch (e) {
    // 已结束
  }
  showToast('已停止生成')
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
      stopTimer()
      stopSessionTimer()
      stopPrepare()
      sessionExpired.value = false
      sessionRemain.value = 0
      localStorage.removeItem(DEADLINE_KEY)
      remainSec.value = 0
      addMessage('ai', WELCOME)
      showToast('已重新开始')
      startPrepare(prepareLimitSec)
    })
    .catch(() => {})
}

onMounted(() => {
  if (messages.value.length === 0) addMessage('ai', WELCOME)

  // 恢复草稿后按内容把输入框撑到合适高度
  nextTick(autoGrow)

  if (!progress.value.finished) {
    if (progress.value.index < 0) {
      // 刚进来、还没开题：真实模式给一段准备时间，到点自动开题；训练模式直接开题
      startPrepare(prepareLimitSec)
    } else {
      // 真实模式：从别处切回来时，整场与本题都接着计时
      startSessionTimer()
      if (limitEnabled) startTimer(answerLimitSec)
    }
  }

  // 语音实例懒加载，首次点击语音按钮时再创建；浏览器不支持则提示降级为文字
  if (!speechSupported.value) {
    showToast('当前环境不支持语音输入，已切换为文字模式')
  }
})

// 离开页面立刻停掉播报，并中止还在跑的流式请求
let activeAbort = null
onUnmounted(() => {
  stopSpeaking()
  stopTimer()

  // 关麦：录音没结束就切页/退出时，麦克风必须释放，否则手机上顶栏一直留着录音标志
  armToken += 1
  recSoftStop = true
  if (recRestartTimer) {
    clearTimeout(recRestartTimer)
    recRestartTimer = 0
  }
  clearAutoStop()
  stopTick()
  recording.value = false
  const mr = mediaRecorder
  mediaRecorder = null
  if (mr) {
    mr.onstop = null
    if (mr.state !== 'inactive') {
      try { mr.stop() } catch (e) { /* 已停止 */ }
    }
    try { mr.stream.getTracks().forEach((t) => t.stop()) } catch (e) { /* 已释放 */ }
  }
  if (recognition) {
    try { recognition.stop() } catch (e) { /* 已停止 */ }
  }

  if (activeAbort) {
    try { activeAbort.abort() } catch (e) { /* 已结束 */ }
    activeAbort = null
  }
})
</script>

<template>
  <div class="ai-chat">
    <!-- 顶部 -->
    <div class="header">
      <div class="header-left">
        <van-icon name="chat-o" class="header-icon" />
        <span class="header-title">面试有据</span>
      </div>
      <div class="header-right">
        <span class="job-tag">{{ position }}</span>
        <van-button size="mini" type="primary" plain @click="goReport">查看报告</van-button>
        <van-icon
          v-if="ttsSupported"
          name="volume-o"
          class="clear-icon"
          :class="{ 'tts-muted': !ttsEnabled }"
          @click="toggleTts"
        />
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

    <!-- 真实模式倒计时：训练模式不渲染 -->
    <div v-if="limitEnabled && (timerRunning || sessionRunning)" class="timer-bar" :class="{ danger: timerDanger || sessionDanger }">
      <van-icon name="clock-o" />
      <span v-if="timerRunning" class="timer-text">本题剩余 {{ remainText }}</span>
      <span v-else class="timer-text">{{ sessionExpired ? '本场已结束' : '准备中' }}</span>
      <span v-if="sessionRunning" class="timer-session">整场 {{ sessionText }}</span>
      <span class="timer-tip">超时自动提交</span>
    </div>

    <!-- 开考前准备：真实模式给一段准备时间，可提前开始 -->
    <div v-if="preparing" class="prepare-bar">
      <span class="prepare-text">准备中 {{ prepareRemain }} 秒后开始，可先看一遍简历</span>
      <van-button size="mini" type="primary" @click="beginInterview">准备好了</van-button>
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

    <!-- 录音回放确认：松手后不直接发送，先试听再决定发送还是重录 -->
    <div v-if="pendingAudio && !progress.finished" class="audio-preview">
      <audio :src="pendingAudio.url" controls class="audio-player"></audio>
      <div class="audio-actions">
        <span class="audio-duration">{{ pendingAudio.duration }} 秒</span>
        <van-button size="mini" plain @click="clearPendingAudio">重录</van-button>
        <van-button size="mini" type="primary" :loading="sendingAudio" @click="sendPendingAudio">
          发送
        </van-button>
      </div>
    </div>

    <!-- 输入 / 报告入口 -->
    <div v-if="recording" class="rec-tip">
      <span class="rec-dot"></span>
      <span>正在录音 {{ recClock }}，说完点「结束」</span>
    </div>
    <div v-if="recording" class="rec-subtip">一次说 30～60 秒最稳；说到一半可先点「结束」再续录，识别文字会实时出现在输入框里，可手动补改。</div>
    <div v-if="!progress.finished" class="input-bar">
      <!-- 点击式录音：点一下开录、再点一下结束。长按拦截见 style 里的 record-btn -->
      <van-button
        v-if="recSupported"
        class="voice-btn record-btn"
        :class="{ 'record-btn--live': recording }"
        size="small"
        :type="recording ? 'danger' : 'default'"
        @click="toggleRecord"
        @contextmenu="blockLongPress"
        @selectstart.prevent
        @dragstart.prevent
      >
        {{ recording ? '结束录音' : '点击说话' }}
      </van-button>
      <van-button
        v-else-if="speechSupported && !voiceUnavailable"
        class="voice-btn"
        size="small"
        :type="listening ? 'danger' : 'default'"
        :icon="listening ? 'pause-circle-o' : 'volume-o'"
        @click="toggleVoice"
      />
      <textarea
        ref="inputEl"
        v-model="inputText"
        class="msg-input"
        rows="1"
        :placeholder="listening ? '正在聆听，请说话...' : '输入你的回答，Enter 发送、Shift+Enter 换行'"
        @input="autoGrow"
        @keydown.enter.exact.prevent="sendMessage"
      ></textarea>
      <van-button v-if="sending" type="danger" size="small" @click="stopSending">停止</van-button>
      <van-button v-else type="primary" size="small" @click="sendMessage">发送</van-button>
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

/* 播报关闭时图标压暗，一眼能看出当前是静音状态 */
.tts-muted {
  opacity: 0.35;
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

/* 真实模式倒计时 */
.timer-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 16px;
  font-size: 12px;
  color: #e6a23c;
  background: #fffbe6;
  border-bottom: 1px solid #fff1c2;
  flex-shrink: 0;
}

.timer-bar.danger {
  color: #ee0a24;
  background: #fff1f0;
  border-bottom-color: #ffccc7;
}

.timer-text {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* 整场剩余时间：字号小一号，避免和本题倒计时抢注意力 */
.timer-session {
  padding-left: 8px;
  border-left: 1px solid rgba(0, 0, 0, 0.08);
  font-size: 12px;
  color: #646566;
  font-variant-numeric: tabular-nums;
}

.prepare-bar {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  background: #ecf5ff;
  border-bottom: 1px solid #d9ecff;
  flex-shrink: 0;
}

.prepare-text {
  flex: 1;
  font-size: 12px;
  color: #1989fa;
  line-height: 1.4;
}

.timer-tip {
  margin-left: auto;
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

/* 点击式录音按钮：不再使用长按手势，浏览器也就没机会把触摸判成「选文字 / 标记广告」 */
.record-btn {
  width: auto;
  min-width: 88px;
  height: 36px;
  padding: 0 10px;
  border-radius: 18px;
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
  flex-shrink: 0;
  /* 长按拦截：禁选中、禁 iOS 长按菜单、去掉点击高亮、关掉双击缩放 */
  touch-action: manipulation;
  user-select: none;
  -webkit-user-select: none;
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
}

/* 录音中：呼吸边框，让用户一眼确认还在录 */
.record-btn--live {
  animation: rec-pulse 1.2s ease-in-out infinite;
}

@keyframes rec-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgba(238, 10, 36, 0.35); }
  50% { box-shadow: 0 0 0 6px rgba(238, 10, 36, 0); }
}

/* 录音提示条 */
.rec-subtip {
  padding: 6px 12px 8px;
  font-size: 11px;
  line-height: 16px;
  color: #969799;
  background: #fff1f0;
  border-top: 1px dashed #ffd6d6;
}

.rec-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  font-size: 12px;
  color: #ee0a24;
  background: #fff1f0;
  border-top: 1px solid #ffe1e1;
  flex-shrink: 0;
}

.rec-dot {
  width: 8px;
  height: 8px;
  background: #ee0a24;
  border-radius: 50%;
  animation: rec-blink 1s ease-in-out infinite;
}

@keyframes rec-blink {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.2; }
}

/* 录音回放条 */
.audio-preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background: #f7f8fa;
  border-top: 1px solid #f2f3f5;
  flex-shrink: 0;
}

.audio-player {
  width: 100%;
  height: 34px;
}

.audio-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.audio-duration {
  margin-right: auto;
  font-size: 12px;
  color: #969799;
}

.msg-input {
  flex: 1;
  /* 关键：不让输入框按内容把父容器撑宽，否则长文本会把「发送」按钮顶出屏幕 */
  min-width: 0;
  width: 0;
  height: 36px;
  max-height: 110px;
  padding: 8px 12px;
  font-size: 14px;
  line-height: 20px;
  font-family: inherit;
  background: #f7f8fa;
  border: 1px solid #dcdee0;
  border-radius: 18px;
  outline: none;
  resize: none;
  overflow-y: auto;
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
  min-width: 56px;
  height: 36px;
  flex-shrink: 0;
}
</style>
