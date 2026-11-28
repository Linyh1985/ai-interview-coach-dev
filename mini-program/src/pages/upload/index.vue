<script setup>
import { ref } from 'vue'
import { analyzeResume, matchJobs, parsePdf } from '../../utils/api'

// 解析出的简历文本（支持粘贴，也可上传 PDF 由后端抽取）
const resumeText = ref('')
// 推荐岗位列表
const jobs = ref([])
const matching = ref(false)
// 「开始模拟面试」按钮 loading
const starting = ref(false)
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
        resumeText.value = (r.text || '').slice(0, 1000)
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

// 调用后端岗位匹配接口
const handleMatch = async () => {
  const text = resumeText.value.trim()
  if (!text) {
    uni.showToast({ title: '请先粘贴简历内容', icon: 'none' })
    return
  }
  matching.value = true
  try {
    const res = await matchJobs({ resumeText: text })
    jobs.value = res.jobs || []
    if (res.defaulted) {
      uni.showToast({ title: '简历内容较少，已为你推荐热门岗位', icon: 'none' })
    }
  } catch (error) {
    uni.showToast({ title: error.message || '岗位匹配失败', icon: 'none' })
  } finally {
    matching.value = false
  }
}

// 用选中岗位开始模拟面试
const startInterview = async (job) => {
  starting.value = true
  try {
    const res = await analyzeResume({ position: job.name, resume: resumeText.value.trim() })
    uni.setStorageSync('interview_session_id', res.sessionId)
    uni.setStorageSync('interview_profile', JSON.stringify(res.profile))
    uni.removeStorageSync('interview_chat_history')
    uni.removeStorageSync('interview_progress')
    // ai 为 tabBar 页，用 switchTab；岗位由 storage 中的 profile 传递
    uni.switchTab({ url: '/pages/ai/index' })
  } catch (error) {
    uni.showToast({ title: error.message || '启动面试失败，请稍后重试', icon: 'none' })
  } finally {
    starting.value = false
  }
}

// 匹配度颜色
const matchColor = (match) => {
  if (match >= 60) return '#07c160'
  if (match >= 40) return '#1989fa'
  return '#969799'
}
</script>

<template>
  <view class="upload-page">
    <view class="header">
      <view class="header-title">简历文本 → 岗位推荐</view>
      <view class="header-sub">粘贴简历内容，自动为你匹配最合适的岗位</view>
    </view>

    <!-- 简历输入 -->
    <view class="card">
      <view class="card-title">
        <view class="title-bar"></view>
        <view class="title-text">粘贴简历</view>
        <view class="title-bar"></view>
      </view>
      <view class="pdf-wrap">
        <button class="btn-pdf" :loading="uploading" :disabled="uploading" @click="chooseAndUploadPdf">
          {{ uploading ? '正在解析 PDF...' : '上传 PDF 简历' }}
        </button>
      </view>
      <textarea
        v-model="resumeText"
        class="resume-input"
        placeholder="粘贴简历内容，或上传 PDF 自动提取：专业、实习、项目、技能与成果"
        maxlength="1000"
        auto-height
      />
      <view class="char-count">共 {{ resumeText.length }} 字</view>
      <view class="match-wrap">
        <button class="btn-primary" :loading="matching" :disabled="matching" @click="handleMatch">
          {{ matching ? '正在匹配...' : '匹配推荐岗位' }}
        </button>
      </view>
    </view>

    <!-- 推荐岗位列表 -->
    <view v-if="jobs.length" class="card">
      <view class="card-title">
        <view class="title-bar"></view>
        <view class="title-text">推荐岗位</view>
        <view class="title-bar"></view>
      </view>

      <view v-for="(job, index) in jobs" :key="job.name" class="job-item">
        <view class="job-head">
          <view class="job-rank">{{ index + 1 }}</view>
          <view class="job-name">{{ job.name }}</view>
          <view class="job-match" :style="{ color: matchColor(job.match) }">{{ job.match }}%</view>
        </view>
        <view class="job-reason">{{ job.reason }}</view>
        <view class="job-desc">{{ job.description }}</view>
        <button
          class="btn-primary job-btn"
          :loading="starting"
          :disabled="starting"
          @click="startInterview(job)"
        >
          用这个岗位开始模拟面试
        </button>
      </view>
    </view>

    <!-- 空状态 -->
    <view v-if="!matching && !jobs.length" class="empty">
      <view class="empty-icon">📋</view>
      <view class="empty-text">粘贴简历后将为你智能匹配岗位</view>
    </view>
  </view>
</template>

<style scoped>
.upload-page {
  min-height: 100vh;
  background: #f7f8fa;
  padding-bottom: 32rpx;
}

.header {
  padding: 36rpx 32rpx 32rpx;
  text-align: center;
  background: #fff;
  border-bottom: 1rpx solid #f2f3f5;
}

.header-title {
  font-size: 40rpx;
  font-weight: 600;
  color: #323233;
}

.header-sub {
  margin-top: 12rpx;
  font-size: 26rpx;
  color: #969799;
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

.resume-input {
  width: 100%;
  min-height: 200rpx;
  padding: 20rpx 24rpx;
  background: #f7f8fa;
  border-radius: 16rpx;
  font-size: 26rpx;
  line-height: 1.7;
  box-sizing: border-box;
}

.char-count {
  margin-top: 12rpx;
  font-size: 22rpx;
  color: #969799;
  text-align: right;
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

.match-wrap {
  margin-top: 24rpx;
}

.btn-primary {
  border-radius: 16rpx;
  background: #1989fa;
  color: #fff;
  font-size: 30rpx;
  height: 84rpx;
  line-height: 84rpx;
}

.job-item {
  padding: 24rpx 0;
  border-bottom: 1rpx solid #f2f3f5;
}

.job-item:last-child {
  border-bottom: none;
}

.job-head {
  display: flex;
  align-items: center;
  gap: 16rpx;
}

.job-rank {
  width: 40rpx;
  height: 40rpx;
  line-height: 40rpx;
  text-align: center;
  background: #1989fa;
  color: #fff;
  border-radius: 50%;
  font-size: 24rpx;
  font-weight: 600;
  flex-shrink: 0;
}

.job-name {
  flex: 1;
  font-size: 30rpx;
  font-weight: 600;
  color: #323233;
}

.job-match {
  font-size: 32rpx;
  font-weight: 700;
}

.job-reason {
  margin-top: 16rpx;
  font-size: 26rpx;
  line-height: 1.6;
  color: #646566;
}

.job-desc {
  margin-top: 8rpx;
  font-size: 24rpx;
  color: #969799;
}

.job-btn {
  margin-top: 20rpx;
  height: 76rpx;
  line-height: 76rpx;
  font-size: 26rpx;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 80rpx 0;
  color: #c8c9cc;
}

.empty-icon {
  font-size: 64rpx;
}

.empty-text {
  margin-top: 20rpx;
  font-size: 26rpx;
}
</style>
