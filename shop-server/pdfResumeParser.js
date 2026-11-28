// PDF 简历解析：multer 内存接收 + pdf-parse(v2) 抽取文本
// 说明：本模块只负责把 PDF 抽成纯文本，后续岗位匹配 / 选题仍走既有规则与检索，不改评分公式。
const multer = require('multer')
const { PDFParse } = require('pdf-parse')

const MAX_SIZE = 5 * 1024 * 1024 // 5MB
const MAX_TEXT = 3000 // 抽取文本上限，避免超长简历撑爆题库上下文

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_SIZE, files: 1 },
  fileFilter(req, file, cb) {
    const isPdf =
      file.mimetype === 'application/pdf' || /\.pdf$/i.test(file.originalname || '')
    if (isPdf) {
      cb(null, true)
    } else {
      cb(new Error('仅支持 PDF 格式的简历文件'), false)
    }
  },
})

// 清洗：去多余空白、合并空行、压缩连续空格、去掉 v2 自带页码标记（-- 1 of 1 --）
function cleanText(raw) {
  if (!raw) return ''
  return raw
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^--\s*\d+\s+of\s+\d+\s*--$/.test(line))
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .slice(0, MAX_TEXT)
}

// 抽取 PDF 文本；返回 { text, chars }
async function extractPdfText(buffer) {
  const parser = new PDFParse({ data: buffer })
  try {
    const result = await parser.getText()
    const text = cleanText((result && result.text) || '')
    if (!text) throw new Error('未能从 PDF 中提取到文字，请改用粘贴简历内容')
    return { text, chars: text.length }
  } finally {
    try { await parser.destroy() } catch (_) { /* 销毁失败不影响主流程 */ }
  }
}

module.exports = { upload, extractPdfText, MAX_SIZE }
