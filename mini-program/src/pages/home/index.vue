<script setup>
import { reactive, ref } from 'vue'
import { analyzeResume, parsePdf } from '../../utils/api'
import { getUser, logout } from '../../utils/auth'

const user = getUser()
const userName = (user && (user.nickname || user.username)) || '同学'

// 表单：目标岗位 + 简历简述 + 岗位 JD（可选）
const formData = reactive({ position: '', resume: '', jd: '' })
const loading = ref(false)
// 面试官：tech 技术面 / hr HR 面
const persona = ref('tech')
// 面试模式：training 不限时 / real 每题限时 + 整场封顶
const mode = ref('training')
// PDF 上传中
const uploading = ref(false)

// 选择聊天记录中的 PDF 简历并上传抽取文本
const chooseAndUploadPdf = () => {
  if (uploading.value) return
  uni.chooseMessageFile({
    count: 1,
    type: 'file',
    extension: ['pdf'],
    success: async (res) => {
      const file = res.tempFiles && res.tempFiles[0]
      if (!file || !file.path) return
      if (file.size > 5 * 1024 * 1024) {
        uni.showToast({ title: 'PDF 文件不能超过 5MB', icon: 'none' })
        return
      }
      uploading.value = true
      try {
        const r = await parsePdf(file.path)
        formData.resume = (r.text || '').slice(0, 500)
        uni.showToast({ title: '已从 PDF 提取简历', icon: 'success' })
      } catch (error) {
        uni.showToast({ title: error.message || 'PDF 解析失败，请改用粘贴', icon: 'none' })
      } finally {
        uploading.value = false
      }
    },
    fail: () => { /* 用户取消选择，不提示 */ },
  })
}

// 任务1 产出的岗位画像与题库信息
const profile = ref(null)
const bankMeta = ref({})
const total = ref(0)
const preview = ref([])
// JD 结构化结果（贴了 JD 才有）
const jdProfile = ref(null)

const goHistory = () => {
  uni.navigateTo({ url: '/pages/history/index' })
}

const onLogout = () => {
  uni.showModal({
    title: '退出登录',
    content: '确定退出当前账号吗？',
    success: (res) => {
      if (res.confirm) {
        logout()
        uni.reLaunch({ url: '/pages/login/index' })
      }
    },
  })
}

// 调后端解析简历，生成岗位画像与三类题库
const handleAnalyze = async () => {
  const position = formData.position.trim()
  const resume = formData.resume.trim()
  const jd = formData.jd.trim()

  if (!position || !resume) {
    uni.showToast({ title: '请填写岗位和简历', icon: 'none' })
    return
  }

  loading.value = true
  try {
    const res = await analyzeResume({ position, resume, jd, persona: persona.value, mode: mode.value })
    profile.value = res.profile
    bankMeta.value = res.bankMeta || {}
    total.value = res.total || 0
    preview.value = res.preview || []
    jdProfile.value = res.jd || null

    // 供面试页与报告页复用
    uni.setStorageSync('interview_session_id', res.sessionId)
    uni.setStorageSync('interview_profile', JSON.stringify(res.profile))
    // 限时参数由后端下发，前端不写死数字
    uni.setStorageSync('interview_mode', res.mode || 'training')
    uni.setStorageSync('interview_timing', JSON.stringify(res.timing || {}))
    // 重新解析相当于开始新一场面试，清掉旧聊天、旧进度与旧截止时间
    uni.removeStorageSync('interview_chat_history')
    uni.removeStorageSync('interview_progress')
    uni.removeStorageSync('interview_deadline')
    uni.showToast({ title: jdProfile.value ? '画像与 JD 要求已生成' : '岗位画像已生成', icon: 'success' })
  } catch (error) {
    uni.showToast({ title: error.message || '简历解析失败，请稍后重试', icon: 'none' })
  } finally {
    loading.value = false
  }
}

// 进入任务2：多轮模拟面试（ai 为 tabBar 页，用 switchTab）
const startInterview = () => {
  if (!profile.value) {
    uni.showToast({ title: '请先解析简历', icon: 'none' })
    return
  }
  uni.switchTab({ url: '/pages/ai/index' })
}
</script>

<template>
  <view class="home">
    <!-- 顶部 -->
    <view class="header">
      <view class="header-row">
        <view class="header-main">
          <view class="header-title">AI 模拟面试教练</view>
          <view class="header-sub">你好，{{ userName }} · 解析简历，生成岗位画像与三类题库</view>
        </view>
        <view class="header-actions">
          <button size="mini" class="btn-plain" @click="goHistory">历史记录</button>
          <button size="mini" class="btn-plain" @click="onLogout">退出</button>
        </view>
      </view>
    </view>

    <!-- 简历输入 -->
    <view class="form-card">
      <input
        v-model="formData.position"
        class="field field-input"
        placeholder="目标岗位，如：前端开发工程师 / 销售实习生"
        maxlength="20"
      />
      <view class="pdf-wrap">
        <button class="btn-pdf" :loading="uploading" :disabled="uploading" @click="chooseAndUploadPdf">
          {{ uploading ? '正在解析 PDF...' : '上传 PDF 简历' }}
        </button>
      </view>
      <textarea
        v-model="formData.resume"
        class="field field-textarea"
        placeholder="粘贴简历内容，或上传 PDF 自动提取：专业、实习、项目、技能与成果"
        maxlength="500"
        :show-confirm-bar="false"
      />
      <view class="char-count">{{ formData.resume.length }}/500</view>

      <textarea
        v-model="formData.jd"
        class="field field-textarea field-jd"
        placeholder="粘贴岗位 JD（可选）：贴上后会按 JD 要求定向出题，简历没写的能力会被重点追问"
        maxlength="1200"
        :show-confirm-bar="false"
      />
      <view class="char-count">{{ formData.jd.length }}/1200</view>

      <view class="opt-row">
        <text class="opt-label">面试官</text>
        <view class="seg">
          <view class="seg-item" :class="{ active: persona === 'tech' }" @click="persona = 'tech'">技术面</view>
          <view class="seg-item" :class="{ active: persona === 'hr' }" @click="persona = 'hr'">HR 面</view>
        </view>
      </view>

      <view class="opt-row">
        <text class="opt-label">面试模式</text>
        <view class="seg">
          <view class="seg-item" :class="{ active: mode === 'training' }" @click="mode = 'training'">训练不限时</view>
          <view class="seg-item" :class="{ active: mode === 'real' }" @click="mode = 'real'">真实限时</view>
        </view>
      </view>
      <view class="opt-tip">{{ mode === 'real' ? '每题限时作答，整场封顶，到点自动收尾出报告' : '不限时，适合第一次练，答完再想也没关系' }}</view>

      <view class="submit-wrap">
        <button class="btn-primary" :loading="loading" :disabled="loading" @click="handleAnalyze">
          {{ profile ? '重新解析简历' : '解析简历并生成题库' }}
        </button>
      </view>
    </view>

    <!-- 已识别的 JD 要求 -->
    <view v-if="jdProfile" class="card">
      <view class="card-title">
        <view class="title-bar"></view>
        <view class="title-text">JD 已识别</view>
        <view class="title-bar"></view>
      </view>
      <view class="row">
        <text class="row-label">岗位</text>
        <text class="row-value">{{ jdProfile.role || profile.position }}</text>
      </view>
      <view class="sub-title">硬性要求（出题优先覆盖，简历没写的会重点追问）</view>
      <view v-for="(item, i) in jdProfile.must" :key="'m' + i" class="req-item">
        <text class="req-tag req-must">必须</text>
        <text class="req-text">{{ item }}</text>
      </view>
      <template v-if="jdProfile.nice && jdProfile.nice.length">
        <view class="sub-title">加分项</view>
        <view v-for="(item, i) in jdProfile.nice" :key="'n' + i" class="req-item">
          <text class="req-tag req-nice">加分</text>
          <text class="req-text">{{ item }}</text>
        </view>
      </template>
    </view>

    <!-- 岗位画像 -->
    <template v-if="profile">
      <view class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">岗位画像</view>
          <view class="title-bar"></view>
        </view>

        <view class="row">
          <text class="row-label">目标岗位</text>
          <text class="row-value">{{ profile.position }}</text>
        </view>

        <view class="keywords">
          <view v-for="keyword in profile.keywords" :key="keyword" class="keyword-tag">
            {{ keyword }}
          </view>
        </view>

        <view class="summary">{{ profile.summary }}</view>

        <view v-if="profile.highlights && profile.highlights.length" class="highlights">
          <view class="sub-title">简历亮点</view>
          <view v-for="(item, i) in profile.highlights" :key="i" class="highlight-item">
            {{ i + 1 }}. {{ item }}
          </view>
        </view>
      </view>

      <!-- 题库构成 -->
      <view class="card">
        <view class="card-title">
          <view class="title-bar"></view>
          <view class="title-text">题库构成</view>
          <view class="title-bar"></view>
        </view>

        <view class="bank-grid">
          <view class="bank-item">
            <view class="bank-num">{{ bankMeta['技术'] || 0 }}</view>
            <view class="bank-label">技术题</view>
          </view>
          <view class="bank-item">
            <view class="bank-num">{{ bankMeta['项目'] || 0 }}</view>
            <view class="bank-label">项目题</view>
          </view>
          <view class="bank-item">
            <view class="bank-num">{{ bankMeta['行为'] || 0 }}</view>
            <view class="bank-label">行为题</view>
          </view>
        </view>
        <view class="bank-total">共生成 {{ total }} 道题，支持多轮追问</view>

        <view class="preview">
          <view v-for="item in preview" :key="item.question" class="preview-item">
            <view class="preview-type">{{ item.type }}</view>
            <text class="preview-text">{{ item.question }}</text>
          </view>
        </view>
      </view>

      <view class="footer">
        <button class="btn-primary" @click="startInterview">开始模拟面试</button>
      </view>
    </template>
  </view>
</template>

<style scoped>
.home {
  min-height: 100vh;
  background: #f7f8fa;
  padding-bottom: 32rpx;
}

.header {
  padding: 32rpx 32rpx 28rpx;
  background: #fff;
  border-bottom: 1rpx solid #f2f3f5;
}

.header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16rpx;
}

.header-main {
  flex: 1;
}

.header-title {
  font-size: 40rpx;
  font-weight: 600;
  color: #323233;
}

.header-sub {
  margin-top: 12rpx;
  font-size: 24rpx;
  line-height: 1.5;
  color: #969799;
}

.header-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 16rpx;
  flex-shrink: 0;
}

.btn-plain {
  font-size: 22rpx;
  color: #1989fa;
  background: #fff;
  border: 1rpx solid #1989fa;
  border-radius: 16rpx;
  padding: 0 20rpx;
  line-height: 52rpx;
  height: 52rpx;
}

.form-card {
  margin: 24rpx;
  padding: 28rpx 24rpx 32rpx;
  background: #fff;
  border-radius: 24rpx;
}

.field {
  width: 100%;
  background: #f7f8fa;
  border-radius: 16rpx;
  font-size: 28rpx;
  box-sizing: border-box;
}

.field-input {
  height: 88rpx;
  padding: 0 24rpx;
  margin-bottom: 24rpx;
}

.field-textarea {
  padding: 20rpx 24rpx;
  min-height: 180rpx;
  line-height: 1.6;
}

.field-jd {
  min-height: 140rpx;
  margin-top: 24rpx;
}

.opt-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 24rpx;
}

.opt-label {
  font-size: 26rpx;
  color: #646566;
}

.seg {
  display: flex;
  background: #f2f3f5;
  border-radius: 12rpx;
  padding: 4rpx;
}

.seg-item {
  padding: 8rpx 20rpx;
  font-size: 24rpx;
  color: #646566;
  border-radius: 10rpx;
}

.seg-item.active {
  background: #fff;
  color: #1989fa;
  font-weight: 600;
}

.opt-tip {
  margin-top: 12rpx;
  font-size: 22rpx;
  color: #c8c9cc;
  text-align: right;
}

.req-item {
  display: flex;
  align-items: flex-start;
  gap: 12rpx;
  margin-bottom: 12rpx;
}

.req-tag {
  flex-shrink: 0;
  font-size: 20rpx;
  padding: 2rpx 10rpx;
  border-radius: 8rpx;
  margin-top: 4rpx;
}

.req-must {
  color: #ee0a24;
  background: #fff1f0;
}

.req-nice {
  color: #1989fa;
  background: #f2f8ff;
}

.req-text {
  flex: 1;
  font-size: 24rpx;
  line-height: 1.6;
  color: #646566;
}

.char-count {
  margin-top: 12rpx;
  text-align: right;
  font-size: 22rpx;
  color: #c8c9cc;
}

.pdf-wrap {
  margin-bottom: 20rpx;
}

.btn-pdf {
  border-radius: 16rpx;
  background: #fff;
  color: #1989fa;
  border: 1rpx solid #1989fa;
  font-size: 28rpx;
  height: 76rpx;
  line-height: 76rpx;
}

.submit-wrap {
  margin-top: 24rpx;
}

.btn-primary {
  border-radius: 16rpx;
  background: #1989fa;
  color: #fff;
  font-size: 30rpx;
  height: 88rpx;
  line-height: 88rpx;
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

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 20rpx;
}

.row-label {
  font-size: 26rpx;
  color: #969799;
}

.row-value {
  font-size: 28rpx;
  font-weight: 600;
  color: #323233;
}

.keywords {
  display: flex;
  flex-wrap: wrap;
  gap: 12rpx;
  margin-bottom: 20rpx;
}

.keyword-tag {
  padding: 6rpx 20rpx;
  border: 1rpx solid #1989fa;
  color: #1989fa;
  border-radius: 20rpx;
  font-size: 22rpx;
}

.summary {
  font-size: 26rpx;
  line-height: 1.7;
  color: #646566;
}

.sub-title {
  margin: 24rpx 0 12rpx;
  font-size: 26rpx;
  font-weight: 600;
  color: #323233;
}

.highlight-item {
  margin-bottom: 8rpx;
  font-size: 26rpx;
  line-height: 1.6;
  color: #646566;
}

.bank-grid {
  display: flex;
  gap: 20rpx;
}

.bank-item {
  flex: 1;
  padding: 24rpx 0;
  text-align: center;
  background: #f2f8ff;
  border-radius: 16rpx;
}

.bank-num {
  font-size: 44rpx;
  font-weight: 600;
  color: #1989fa;
}

.bank-label {
  margin-top: 4rpx;
  font-size: 24rpx;
  color: #646566;
}

.bank-total {
  margin-top: 20rpx;
  font-size: 24rpx;
  color: #969799;
  text-align: center;
}

.preview {
  margin-top: 24rpx;
  padding-top: 20rpx;
  border-top: 1rpx dashed #ebedf0;
}

.preview-item {
  display: flex;
  gap: 16rpx;
  margin-bottom: 16rpx;
  font-size: 24rpx;
  line-height: 1.6;
  color: #646566;
}

.preview-type {
  flex-shrink: 0;
  color: #1989fa;
  font-size: 22rpx;
  padding: 0 12rpx;
  border: 1rpx solid #cde7ff;
  border-radius: 12rpx;
  height: 36rpx;
  line-height: 34rpx;
}

.preview-text {
  flex: 1;
}

.footer {
  padding: 8rpx 32rpx 0;
}
</style>
