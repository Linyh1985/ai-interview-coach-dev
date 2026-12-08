<script setup>
import { reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { showConfirmDialog, showToast } from 'vant'
import { analyzeResume, diagnoseResume, matchJobs, parsePdf } from '../utils/ai'
import ResumeDiagnosisCard from '../components/ResumeDiagnosisCard.vue'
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

// 表单：目标岗位 + 简历 + 岗位 JD（可选）
const formData = reactive({ position: '', resume: '', jd: '' })
const loading = ref(false)
// 面试官人格：tech 技术面 / hr HR 面
const persona = ref('tech')
// 面试模式：training 不限时 / real 每题限时（贴近企业 AI 面试节奏）
const mode = ref('training')
// 任务1 产出的岗位画像与题库信息
const profile = ref(null)
const bankMeta = ref({})
const total = ref(0)
const preview = ref([])
const sessionId = ref('')
// JD 结构化结果（贴了 JD 才有）
const jdProfile = ref(null)

// PDF 上传
const fileList = ref([])
const uploading = ref(false)
// 岗位推荐
const jobs = ref([])
const matching = ref(false)
const showJobs = ref(false)
const starting = ref(false)

// 简历诊断（四维规则打分）：填完简历后可先诊断，再决定投什么岗、怎么改
const diagnosis = ref(null)
const diagLoading = ref(false)

// van-uploader 选择文件后回调：抽取文字直接填进简历输入框
const onFileRead = async (file) => {
  const target = Array.isArray(file) ? file[0] : file
  const f = target?.file || target
  if (!f) return

  if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
    showToast('请选择 PDF 文件')
    return
  }
  if (f.size > 5 * 1024 * 1024) {
    showToast('PDF 文件不能超过 5MB')
    return
  }

  uploading.value = true
  try {
    const res = await parsePdf(f)
    const text = (res.text || '').trim()
    if (!text) {
      showToast('未提取到文字，请确认 PDF 内容')
    } else {
      formData.resume = text
      showToast(`已提取 ${text.length} 字，可继续编辑`)
    }
  } catch (error) {
    console.error('PDF 解析失败：', error)
    showToast(error.message || 'PDF 解析失败，请重试')
  } finally {
    uploading.value = false
  }
}

// 岗位推荐：用当前简历文本匹配
const handleMatch = async () => {
  if (!formData.resume.trim()) {
    showToast('先填写或上传简历')
    return
  }
  matching.value = true
  showJobs.value = true
  try {
    const res = await matchJobs({ resumeText: formData.resume.trim() })
    jobs.value = res.jobs || []
    if (!jobs.value.length) showToast('暂无匹配结果')
  } catch (error) {
    showToast(error.message || '岗位匹配失败')
  } finally {
    matching.value = false
  }
}

// 简历诊断：先看清四维得分与证据，再决定是先改简历还是直接开练
const handleDiagnose = async () => {
  const resume = formData.resume.trim()
  if (resume.length < 30) {
    showToast('简历内容太短，至少 30 字才能诊断')
    return
  }
  diagLoading.value = true
  try {
    const res = await diagnoseResume({
      resumeText: resume,
      jd: formData.jd.trim(),
      position: formData.position.trim(),
    })
    diagnosis.value = res
  } catch (error) {
    showToast(error.message || '简历诊断失败')
  } finally {
    diagLoading.value = false
  }
}

const pickJob = (job) => {
  formData.position = String(job.name || '').slice(0, 20)
  showJobs.value = false
  showToast(`已选：${job.name}`)
}

const matchColor = (match) => {
  const n = Number(match) || 0
  if (n >= 80) return '#07c160'
  if (n >= 60) return '#1989fa'
  return '#969799'
}

// 调后端解析简历，生成岗位画像与三类题库（带 JD 时按 JD 定向出题）
const handleAnalyze = async () => {
  const position = formData.position.trim()
  const resume = formData.resume.trim()
  const jd = formData.jd.trim()

  if (!position || !resume) {
    showToast('请填写岗位和简历')
    return
  }

  loading.value = true
  try {
    const res = await analyzeResume({ position, resume, jd, persona: persona.value, mode: mode.value })
    sessionId.value = res.sessionId
    profile.value = res.profile
    bankMeta.value = res.bankMeta
    total.value = res.total
    preview.value = res.preview
    jdProfile.value = res.jd || null

    // 供面试页与报告页复用
    localStorage.setItem('interview_session_id', res.sessionId)
    localStorage.setItem('interview_profile', JSON.stringify(res.profile))
    // 限时模式参数由后端下发，前端不写死数字
    localStorage.setItem('interview_mode', res.mode || 'training')
    localStorage.setItem('interview_timing', JSON.stringify(res.timing || {}))
    localStorage.removeItem('interview_chat_history')
    localStorage.removeItem('interview_progress')
    localStorage.removeItem('interview_report')
    showToast(jdProfile.value ? '岗位画像与 JD 要求已生成' : '岗位画像已生成')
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
      text="⚠️ 贴 JD → 解析简历 → 定向面试 → 岗位匹配报告"
      background="#fff7cc"
      color="#e6a23c"
    />

    <div class="header">
      <div class="header-row">
        <div>
          <div class="header-title">面试有据</div>
          <div class="header-sub">你好，{{ userName }} · 按岗位 JD 出题，按简历追问</div>
        </div>
        <div class="header-actions">
          <van-button size="mini" plain type="primary" icon="clock-o" @click="router.push('/history')">
            历史记录
          </van-button>
          <van-button size="mini" plain icon="revoke" @click="handleLogout">退出</van-button>
        </div>
      </div>
    </div>

    <!-- 开考表单：岗位 / JD / 简历 / 模式 -->
    <div class="form-card">
      <van-field
        v-model="formData.position"
        label="目标岗位"
        placeholder="如：AI 应用开发工程师 / 销售实习生"
        maxlength="20"
        clearable
      />

      <!-- 岗位 JD：可选，贴上后出题会贴着岗位要求走 -->
      <van-field
        v-model="formData.jd"
        type="textarea"
        label="岗位 JD"
        placeholder="可选：把招聘 JD 整段粘进来（含职责与任职要求）。贴上后，出题会针对这个岗位，并专门考察简历里没写到、但岗位要求的点"
        rows="4"
        autosize
        maxlength="3000"
        show-word-limit
      />

      <div class="upload-row">
        <van-uploader
          v-model="fileList"
          :after-read="onFileRead"
          accept="application/pdf"
          :max-count="1"
          :show-upload="!fileList.length"
        >
          <van-button size="small" icon="down" plain type="primary">上传 PDF 简历</van-button>
        </van-uploader>
        <span class="upload-hint">{{ uploading ? '正在解析 PDF...' : '自动提取文字填入下方' }}</span>
      </div>

      <van-field
        v-model="formData.resume"
        type="textarea"
        label="简历内容"
        placeholder="粘贴简历：教育背景、实习、项目、技能与成果"
        rows="5"
        autosize
        maxlength="3000"
        show-word-limit
      />

      <!-- 面试官人格 -->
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

      <!-- 面试模式 -->
      <div class="persona-row">
        <span class="persona-label">面试模式</span>
        <div class="persona-switch">
          <div
            class="persona-item wide"
            :class="{ active: mode === 'training' }"
            @click="mode = 'training'"
          >训练模式</div>
          <div
            class="persona-item wide"
            :class="{ active: mode === 'real' }"
            @click="mode = 'real'"
          >真实模式</div>
        </div>
      </div>
      <div class="mode-hint">
        {{ mode === 'real'
          ? '每题 2 分钟作答（含思考），超时自动提交并进入下一题，追问 1 分钟'
          : '不限时，答完想改还能补充，适合打磨答案' }}
      </div>

      <div class="submit-wrap">
        <van-button
          block
          type="primary"
          :loading="loading"
          loading-text="正在解析简历与 JD..."
          @click="handleAnalyze"
        >
          {{ profile ? '重新解析（生成新一场）' : '解析并生成题库' }}
        </van-button>
        <van-button block plain type="primary" class="match-btn" :loading="matching" @click="handleMatch">
          不知道投什么？按简历推荐岗位
        </van-button>
        <van-button
          block
          plain
          type="warning"
          class="match-btn"
          :loading="diagLoading"
          loading-text="正在诊断..."
          @click="handleDiagnose"
        >
          先诊断简历（四维打分）
        </van-button>
      </div>
    </div>

    <!-- 岗位推荐（合并自原「岗位推荐」页） -->
    <div v-if="showJobs" class="card">
      <div class="card-title">
        <span class="title-bar"></span>
        <span class="title-text">推荐岗位</span>
        <span class="title-bar"></span>
      </div>
      <div v-if="matching" class="tips">正在按简历匹配岗位...</div>
      <div v-else-if="!jobs.length" class="tips">暂无匹配结果，可直接手动填目标岗位</div>
      <div v-for="(job, index) in jobs" :key="job.name + index" class="job-item">
        <div class="job-head">
          <div class="job-rank">{{ index + 1 }}</div>
          <div class="job-name">{{ job.name }}</div>
          <div class="job-match" :style="{ color: matchColor(job.match) }">{{ job.match }}%</div>
        </div>
        <div class="job-reason">{{ job.reason }}</div>
        <div class="job-desc">{{ job.description }}</div>
        <van-button size="small" block plain type="primary" class="job-btn" @click="pickJob(job)">
          用这个岗位
        </van-button>
      </div>
    </div>

    <!-- 简历诊断（四维规则打分 + 证据回溯） -->
    <ResumeDiagnosisCard v-if="diagnosis || diagLoading" :result="diagnosis" :loading="diagLoading" />

    <!-- 已识别的 JD 要求 -->
    <div v-if="jdProfile" class="card">
      <div class="card-title">
        <span class="title-bar"></span>
        <span class="title-text">JD 已识别</span>
        <span class="title-bar"></span>
      </div>
      <div class="row">
        <span class="row-label">岗位</span>
        <span class="row-value">{{ jdProfile.role || profile?.position }}</span>
      </div>
      <div class="sub-title">硬性要求（出题会优先覆盖，简历没写的会重点追问）</div>
      <div v-for="(item, i) in jdProfile.must" :key="'m' + i" class="req-item">
        <van-tag type="danger" plain>必须</van-tag>
        <span class="req-text">{{ item }}</span>
      </div>
      <template v-if="jdProfile.nice && jdProfile.nice.length">
        <div class="sub-title">加分项</div>
        <div v-for="(item, i) in jdProfile.nice" :key="'n' + i" class="req-item">
          <van-tag type="primary" plain>加分</van-tag>
          <span class="req-text">{{ item }}</span>
        </div>
      </template>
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
        <div class="bank-total">
          共生成 {{ total }} 道题 · {{ mode === 'real' ? '真实模式（每题限时）' : '训练模式（不限时）' }}
        </div>

        <div class="preview">
          <div
            v-for="item in preview"
            :key="item.question"
            class="preview-item"
          >
            <van-tag type="primary" plain>{{ item.type }}</van-tag>
            <van-tag v-if="item.gap" type="danger" plain>缺口</van-tag>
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

.upload-row {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 4px 16px 8px;
}

.upload-hint {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.5;
  color: #969799;
}

.submit-wrap {
  padding: 12px 16px 0;
}

.match-btn {
  margin-top: 10px;
}

/* 面试官人格 / 模式切换 */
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

.persona-item.wide {
  min-width: 76px;
}

.persona-item.active {
  background: #1989fa;
  color: #fff;
  font-weight: 600;
}

.mode-hint {
  margin: -2px 16px 4px;
  font-size: 11px;
  line-height: 1.5;
  color: #969799;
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

/* JD 要求条目 */
.req-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 6px;
}

.req-text {
  flex: 1;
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

/* 岗位推荐 */
.tips {
  padding: 12px 0;
  font-size: 12px;
  color: #969799;
  text-align: center;
}

.job-item {
  padding: 12px 0;
  border-bottom: 1px dashed #ebedf0;
}

.job-item:last-child {
  border-bottom: none;
}

.job-head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.job-rank {
  width: 20px;
  height: 20px;
  font-size: 12px;
  line-height: 20px;
  color: #fff;
  text-align: center;
  background: #1989fa;
  border-radius: 50%;
}

.job-name {
  flex: 1;
  font-size: 14px;
  font-weight: 600;
  color: #323233;
}

.job-match {
  font-size: 14px;
  font-weight: 600;
}

.job-reason {
  margin: 6px 0 4px;
  font-size: 12px;
  line-height: 1.6;
  color: #646566;
}

.job-desc {
  font-size: 12px;
  line-height: 1.6;
  color: #969799;
}

.job-btn {
  margin-top: 8px;
}

.footer {
  padding: 4px 16px 0;
}
</style>
