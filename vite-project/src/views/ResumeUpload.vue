<script setup>
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
// pdfjs-dist：浏览器端解析 PDF
import * as pdfjsLib from 'pdfjs-dist'
// 关键：用 Vite 的 ?url 导入把 worker 当作可访问资源，避免运行时 404 / fake worker
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { analyzeResume, matchJobs } from '../utils/ai'

// 配置 worker 与中文字体映射（cmaps 已复制到 public/cmaps，dev/build 均可访问）
pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

const router = useRouter()

// 上传文件状态
const fileList = ref([])
const uploading = ref(false)
// 解析出的简历文本
const resumeText = ref('')
// 推荐岗位列表
const jobs = ref([])
const matching = ref(false)
// 「开始模拟面试」按钮 loading
const starting = ref(false)

/**
 * 读取 PDF 文件并提取全部文字
 * @param {File} file
 */
const extractPdfText = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = async () => {
      try {
        const typedArray = new Uint8Array(reader.result)
        const loadingTask = pdfjsLib.getDocument({
          data: typedArray,
          // 中文字体映射：cmaps 目录放在 public/cmaps
          cMapUrl: '/cmaps/',
          cMapPacked: true,
        })
        const pdf = await loadingTask.promise
        let text = ''
        for (let i = 1; i <= pdf.numPages; i += 1) {
          const page = await pdf.getPage(i)
          const content = await page.getTextContent()
          text += content.items.map((item) => item.str).join('') + '\n'
        }
        resolve(text.trim())
      } catch (error) {
        reject(error)
      }
    }
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsArrayBuffer(file)
  })

// van-uploader 选择文件后回调
const onFileRead = async (file) => {
  // file 可能是单个对象或数组（max-count=1 时为单个）
  const target = Array.isArray(file) ? file[0] : file
  const f = target?.file || target
  if (!f) return

  if (f.type !== 'application/pdf' && !/\.pdf$/i.test(f.name || '')) {
    showToast('请选择 PDF 文件')
    return
  }

  uploading.value = true
  jobs.value = []
  resumeText.value = ''
  try {
    const text = await extractPdfText(f)
    resumeText.value = text
    if (!text) {
      showToast('未提取到文字，请确认 PDF 内容')
    } else {
      showToast(`已提取 ${text.length} 字`)
      await handleMatch()
    }
  } catch (error) {
    console.error('PDF 解析失败：', error)
    showToast('PDF 解析失败，请重试')
  } finally {
    uploading.value = false
  }
}

// 调用后端岗位匹配接口
const handleMatch = async () => {
  if (!resumeText.value) {
    showToast('请先上传并解析简历')
    return
  }
  matching.value = true
  try {
    const res = await matchJobs({ resumeText: resumeText.value })
    jobs.value = res.jobs || []
    if (res.defaulted) {
      showToast('简历内容较少，已为你推荐热门岗位')
    }
  } catch (error) {
    showToast(error.message || '岗位匹配失败')
  } finally {
    matching.value = false
  }
}

// 用选中岗位开始模拟面试
const startInterview = async (job) => {
  starting.value = true
  try {
    // 先用「岗位 + 简历文本」创建后端面试会话，保证题库存在
    const res = await analyzeResume({
      position: job.name,
      resume: resumeText.value,
    })
    // 写入 localStorage，供面试页与报告页复用
    localStorage.setItem('interview_session_id', res.sessionId)
    localStorage.setItem('interview_profile', JSON.stringify(res.profile))
    // 新一场面试，清掉旧聊天与旧进度
    localStorage.removeItem('interview_chat_history')
    localStorage.removeItem('interview_progress')
    // 跳转到 /ai，并把岗位名称作为 query 传过去
    router.push({ path: '/ai', query: { position: job.name } })
  } catch (error) {
    showToast(error.message || '启动面试失败，请稍后重试')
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
  <div class="upload-page">
    <div class="header">
      <div class="header-title">PDF 简历上传 → 岗位推荐</div>
      <div class="header-sub">上传 PDF 简历，自动提取文字并为你匹配最合适的岗位</div>
    </div>

    <!-- PDF 上传区 -->
    <div class="card">
      <div class="card-title">
        <span class="title-bar"></span>
        <span class="title-text">上传简历</span>
        <span class="title-bar"></span>
      </div>
      <van-uploader
        v-model="fileList"
        :after-read="onFileRead"
        accept="application/pdf"
        :max-count="1"
        :show-upload="!fileList.length"
      >
        <div class="uploader-box">
          <van-icon name="down" size="28" color="#1989fa" />
          <div class="uploader-text">点击选择 PDF 简历</div>
          <div class="uploader-hint">仅支持 PDF 格式</div>
        </div>
      </van-uploader>
      <div v-if="uploading" class="status-tip">正在解析 PDF，请稍候...</div>
    </div>

    <!-- 提取结果预览 -->
    <div v-if="resumeText" class="card">
      <div class="card-title">
        <span class="title-bar"></span>
        <span class="title-text">简历文本预览</span>
        <span class="title-bar"></span>
      </div>
      <div class="resume-preview">{{ resumeText.slice(0, 300) }}{{ resumeText.length > 300 ? '...' : '' }}</div>
      <div class="char-count">共 {{ resumeText.length }} 字</div>
    </div>

    <!-- 推荐岗位列表 -->
    <div v-if="jobs.length" class="card">
      <div class="card-title">
        <span class="title-bar"></span>
        <span class="title-text">推荐岗位</span>
        <span class="title-bar"></span>
      </div>

      <div
        v-for="(job, index) in jobs"
        :key="job.name"
        class="job-item"
      >
        <div class="job-head">
          <div class="job-rank">{{ index + 1 }}</div>
          <div class="job-name">{{ job.name }}</div>
          <div class="job-match" :style="{ color: matchColor(job.match) }">
            {{ job.match }}%
          </div>
        </div>
        <div class="job-reason">{{ job.reason }}</div>
        <div class="job-desc">{{ job.description }}</div>
        <van-button
          type="primary"
          size="small"
          block
          class="job-btn"
          :loading="starting"
          loading-text="准备中..."
          @click="startInterview(job)"
        >
          用这个岗位开始模拟面试
        </van-button>
      </div>
    </div>

    <!-- 空状态 -->
    <div v-if="!matching && !jobs.length && !uploading" class="empty">
      <van-icon name="orders-o" size="48" color="#c8c9cc" />
      <div class="empty-text">上传简历后将为你智能匹配岗位</div>
    </div>
  </div>
</template>

<style scoped>
.upload-page {
  min-height: 100vh;
  background: #f7f8fa;
  text-align: left;
  padding-bottom: 16px;
}

.header {
  padding: 22px 16px 18px;
  text-align: center;
  background: #fff;
  border-bottom: 1px solid #f2f3f5;
}

.header-title {
  font-size: 20px;
  font-weight: 600;
  color: #323233;
}

.header-sub {
  margin-top: 6px;
  font-size: 13px;
  color: #969799;
}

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

.uploader-box {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px 0;
  border: 1px dashed #dcdee0;
  border-radius: 8px;
  background: #fafbfc;
}

.uploader-text {
  margin-top: 8px;
  font-size: 14px;
  color: #323233;
}

.uploader-hint {
  margin-top: 4px;
  font-size: 12px;
  color: #969799;
}

.status-tip {
  margin-top: 12px;
  text-align: center;
  font-size: 13px;
  color: #1989fa;
}

.resume-preview {
  font-size: 13px;
  line-height: 1.7;
  color: #646566;
  white-space: pre-wrap;
  word-break: break-all;
}

.char-count {
  margin-top: 8px;
  font-size: 12px;
  color: #969799;
  text-align: right;
}

.job-item {
  padding: 12px 0;
  border-bottom: 1px solid #f2f3f5;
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
  line-height: 20px;
  text-align: center;
  background: #1989fa;
  color: #fff;
  border-radius: 50%;
  font-size: 12px;
  font-weight: 600;
}

.job-name {
  flex: 1;
  font-size: 15px;
  font-weight: 600;
  color: #323233;
}

.job-match {
  font-size: 16px;
  font-weight: 700;
}

.job-reason {
  margin-top: 8px;
  font-size: 13px;
  line-height: 1.6;
  color: #646566;
}

.job-desc {
  margin-top: 4px;
  font-size: 12px;
  color: #969799;
}

.job-btn {
  margin-top: 10px;
  border-radius: 10px;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px 0;
  color: #c8c9cc;
}

.empty-text {
  margin-top: 12px;
  font-size: 13px;
}
</style>
