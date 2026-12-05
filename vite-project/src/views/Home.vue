<script setup>
import { reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { analyzeResume } from '../utils/ai'
import { getUser, logout } from '../utils/auth'

const router = useRouter()

const user = getUser()
const userName = user?.nickname || user?.username || '同学'

const handleLogout = () => {
  showConfirmDialog({ title: '退出登录', message: '确定退出当前账号吗？' })
    .then(() => {
      logout()
      router.replace('/login')
    })
    .catch(() => {})
}

// 表单：目标岗位 + 简历简述
const formData = reactive({ position: '', resume: '' })
const loading = ref(false)
// 面试官人格：tech 技术面 / hr HR 面
const persona = ref('tech')
// 任务1 产出的岗位画像与题库信息
const profile = ref(null)
const bankMeta = ref({})
const total = ref(0)
const preview = ref([])
const sessionId = ref('')

// 调后端解析简历，生成岗位画像与三类题库
const handleAnalyze = async () => {
  const position = formData.position.trim()
  const resume = formData.resume.trim()

  if (!position || !resume) {
    showToast('请填写岗位和简历')
    return
  }

  loading.value = true
  try {
    const res = await analyzeResume({ position, resume, persona: persona.value })
    sessionId.value = res.sessionId
    profile.value = res.profile
    bankMeta.value = res.bankMeta
    total.value = res.total
    preview.value = res.preview

    // 供面试页与报告页复用
    localStorage.setItem('interview_session_id', res.sessionId)
    localStorage.setItem('interview_profile', JSON.stringify(res.profile))
    // 重新解析相当于开始新一场面试，清掉旧聊天与旧进度
    localStorage.removeItem('interview_chat_history')
    localStorage.removeItem('interview_progress')
    showToast('岗位画像已生成')
  } catch (error) {
    showToast(error.message || '简历解析失败，请稍后重试')
  } finally {
    loading.value = false
  }
}

// 进入任务2：多轮模拟面试
const startInterview = () => {
  if (!profile.value) {
    showToast('请先解析简历')
    return
  }
  router.push('/ai')
}
</script>

<template>
  <div class="home">
    <van-notice-bar
      scrollable
      left-icon="volume-o"
      text="⚠️ 简历解析 → 多轮模拟面试 → 评估与提升报告"
      background="#fff7cc"
      color="#e6a23c"
    />

    <div class="header">
      <div class="header-row">
        <div>
          <div class="header-title">AI 模拟面试教练</div>
          <div class="header-sub">你好，{{ userName }} · 解析简历，生成岗位画像与三类题库</div>
        </div>
        <div class="header-actions">
          <van-button size="mini" plain type="primary" icon="clock-o" @click="router.push('/history')">
            历史记录
          </van-button>
          <van-button size="mini" plain icon="revoke" @click="handleLogout">退出</van-button>
        </div>
      </div>
    </div>

    <!-- 简历输入 -->
    <div class="form-card">
      <van-field
        v-model="formData.position"
        label="目标岗位"
        placeholder="如：前端开发工程师 / 销售实习生"
        maxlength="20"
        clearable
      />
      <van-field
        v-model="formData.resume"
        type="textarea"
        label="简历简述"
        placeholder="粘贴简历内容：专业、实习、项目、技能与成果"
        rows="5"
        autosize
        maxlength="500"
        show-word-limit
      />

      <!-- 面试官人格切换 -->
      <div class="persona-row">
        <span class="persona-label">面试官类型</span>
        <div class="persona-switch">
          <div
            class="persona-item"
            :class="{ active: persona === 'tech' }"
            @click="persona = 'tech'"
          >技术面</div>
          <div
            class="persona-item"
            :class="{ active: persona === 'hr' }"
            @click="persona = 'hr'"
          >HR 面</div>
        </div>
      </div>

      <div class="submit-wrap">
        <van-button
          block
          type="primary"
          :loading="loading"
          loading-text="正在解析简历..."
          @click="handleAnalyze"
        >
          {{ profile ? '重新解析简历' : '解析简历并生成题库' }}
        </van-button>
      </div>
    </div>

    <!-- 岗位画像 -->
    <template v-if="profile">
      <div class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">岗位画像</span>
          <span class="title-bar"></span>
        </div>

        <div class="row">
          <span class="row-label">目标岗位</span>
          <span class="row-value">{{ profile.position }}</span>
        </div>

        <div class="keywords">
          <van-tag
            v-for="keyword in profile.keywords"
            :key="keyword"
            type="primary"
            plain
            class="keyword-tag"
          >
            {{ keyword }}
          </van-tag>
        </div>

        <div class="summary">{{ profile.summary }}</div>

        <div v-if="profile.highlights.length" class="highlights">
          <div class="sub-title">简历亮点</div>
          <div v-for="(item, i) in profile.highlights" :key="i" class="highlight-item">
            {{ i + 1 }}. {{ item }}
          </div>
        </div>
      </div>

      <!-- 题库构成 -->
      <div class="card">
        <div class="card-title">
          <span class="title-bar"></span>
          <span class="title-text">题库构成</span>
          <span class="title-bar"></span>
        </div>

        <div class="bank-grid">
          <div class="bank-item">
            <div class="bank-num">{{ bankMeta['技术'] || 0 }}</div>
            <div class="bank-label">技术题</div>
          </div>
          <div class="bank-item">
            <div class="bank-num">{{ bankMeta['项目'] || 0 }}</div>
            <div class="bank-label">项目题</div>
          </div>
          <div class="bank-item">
            <div class="bank-num">{{ bankMeta['行为'] || 0 }}</div>
            <div class="bank-label">行为题</div>
          </div>
        </div>
        <div class="bank-total">共生成 {{ total }} 道题，支持多轮追问</div>

        <div class="preview">
          <div
            v-for="item in preview"
            :key="item.question"
            class="preview-item"
          >
            <van-tag type="primary" plain>{{ item.type }}</van-tag>
            <span class="preview-text">{{ item.question }}</span>
          </div>
        </div>
      </div>

      <div class="footer">
        <van-button block type="primary" @click="startInterview">
          开始模拟面试
        </van-button>
      </div>
    </template>
  </div>
</template>

<style scoped>
.home {
  min-height: 100vh;
  background: #f7f8fa;
  text-align: left;
  padding-bottom: 16px;
}

.header {
  padding: 18px 16px 16px;
  background: #fff;
  border-bottom: 1px solid #f2f3f5;
}

.header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}

.header-title {
  font-size: 20px;
  font-weight: 600;
  color: #323233;
}

.header-sub {
  margin-top: 6px;
  font-size: 12px;
  line-height: 1.5;
  color: #969799;
}

.header-actions {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.form-card {
  margin: 12px;
  padding-bottom: 16px;
  background: #fff;
  border-radius: 12px;
  overflow: hidden;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.04);
}

.form-card :deep(.van-cell) {
  padding: 12px 16px;
}

.submit-wrap {
  padding: 12px 16px 0;
}

/* 面试官人格切换 */
.persona-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: 4px 16px 8px;
  padding: 8px 10px;
  background: #f7f8fa;
  border-radius: 8px;
}

.persona-label {
  font-size: 13px;
  color: #646566;
}

.persona-switch {
  display: flex;
  padding: 2px;
  background: #e9ebef;
  border-radius: 14px;
}

.persona-item {
  min-width: 64px;
  padding: 5px 12px;
  font-size: 12px;
  color: #646566;
  text-align: center;
  border-radius: 12px;
  transition: all 0.2s;
}

.persona-item.active {
  background: #1989fa;
  color: #fff;
  font-weight: 600;
}

.submit-wrap :deep(.van-button),
.footer :deep(.van-button) {
  border-radius: 10px;
}

/* 通用卡片 */
.card {
  margin: 12px;
  padding: 16px;
  background: #fff;
  border-radius: 12px;
  box-shadow: 0 2px 8px rgba(25, 137, 250, 0.04);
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

.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
}

.row-label {
  font-size: 13px;
  color: #969799;
}

.row-value {
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}

.keywords {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}

.summary {
  font-size: 13px;
  line-height: 1.7;
  color: #646566;
}

.sub-title {
  margin: 12px 0 6px;
  font-size: 13px;
  font-weight: 600;
  color: #323233;
}

.highlight-item {
  margin-bottom: 4px;
  font-size: 13px;
  line-height: 1.6;
  color: #646566;
}

/* 题库构成 */
.bank-grid {
  display: flex;
  gap: 10px;
}

.bank-item {
  flex: 1;
  padding: 12px 0;
  text-align: center;
  background: #f2f8ff;
  border-radius: 8px;
}

.bank-num {
  font-size: 22px;
  font-weight: 600;
  color: #1989fa;
}

.bank-label {
  margin-top: 2px;
  font-size: 12px;
  color: #646566;
}

.bank-total {
  margin-top: 10px;
  font-size: 12px;
  color: #969799;
  text-align: center;
}

.preview {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed #ebedf0;
}

.preview-item {
  display: flex;
  gap: 8px;
  margin-bottom: 8px;
  font-size: 12px;
  line-height: 1.6;
  color: #646566;
}

.preview-text {
  flex: 1;
}

.footer {
  padding: 4px 16px 0;
}
</style>
