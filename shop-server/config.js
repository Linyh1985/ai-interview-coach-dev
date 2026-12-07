// 后端配置：敏感项全部走环境变量，缺省值仅用于本地开发
const path = require('path')
const isProd = process.env.NODE_ENV === 'production'
const jwtSecret = process.env.JWT_SECRET
// 生产环境必须显式配置 JWT_SECRET，避免用硬编码兜底导致 token 可被伪造
if (isProd && !jwtSecret) {
  throw new Error('生产环境必须通过环境变量配置 JWT_SECRET')
}
module.exports = {
  isProd,
  port: process.env.PORT || 3000,
  jwtSecret: jwtSecret || 'interview-coach-dev-secret-2026-change-in-prod',
  jwtExpire: process.env.JWT_EXPIRE || '7d',
  // 数据库文件路径：DB_PATH 环境变量优先；缺省落到后端目录上一级的 data/interview.db
  dbPath: process.env.DB_PATH || path.resolve(__dirname, '../data/interview.db'),
  // 运维导出密钥：/api/admin/export 用它鉴权，把线上库拉到本地做备份。
  // 免费容器重建会重置文件系统，测试数据只存在容器里迟早会丢。
  adminExportKey: process.env.ADMIN_EXPORT_KEY || 'ivc-backup-2026',
  // 微信小程序登录（阶段 4 接入；未配置 Secret 时走开发 mock openid）
  // AppID 不涉密可本地缺省；AppSecret 只走环境变量，不写入代码/不提交 Git
  wechat: {
    appId: process.env.WECHAT_APP_ID || 'wx0536b66dd2c466b1',
    appSecret: process.env.WECHAT_APP_SECRET || '',
  },
  // 可选大模型增强（Lv2 骨架）：未配置 API Key 时自动降级回规则引擎，不影响现有主流程。
  // 接入任一 OpenAI 兼容平台（智谱 GLM / 通义 / 豆包等），Key 只走环境变量，不写入代码、不提交 Git。
  llm: {
    enabled: process.env.LLM_ENABLED !== 'false',
    provider: process.env.LLM_PROVIDER || 'zhipu',
    // OpenAI 兼容接口前缀，代码末尾拼接 /chat/completions
    // 智谱示例：https://open.bigmodel.cn/api/paas/v4
    baseUrl: process.env.LLM_BASE_URL || '',
    apiKey: process.env.LLM_API_KEY || '',
    model: process.env.LLM_MODEL || '',
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 15000),
    temperature: Number(process.env.LLM_TEMPERATURE || 0.7),
    maxTokens: Number(process.env.LLM_MAX_TOKENS || 1500),
    // 思考开关：4.7-flash 可 disabled；5.3 系列只能 enabled，思考强度走 reasoningEffort
    // 思考开关：glm-5.3 及以上的模型强制开启思考，传 disabled 会被接口判 400。
    // 因此默认开启，只有显式配置 LLM_THINKING=disabled（如 glm-4 系列）才关闭。
    thinking: process.env.LLM_THINKING || 'enabled',
    reasoningEffort: process.env.LLM_REASONING_EFFORT || 'low',
    // Function Calling 工具调用开关：关闭后回退纯文本生成（模型只出文案，不调工具）
    toolsEnabled: process.env.LLM_TOOLS_ENABLED !== 'false',
  },
  // 真语义向量（embedding）：可与对话模型走不同平台。未单独配置 baseUrl/apiKey 时
  // 回退复用 llm.baseUrl/apiKey；未配置 / 余额不足 / 调用失败时自动回退本地
  // 「哈希 + 近义词归一」向量，选题主流程不中断。
  embedding: {
    enabled: process.env.LLM_EMBEDDING_ENABLED !== 'false',
    // 向量平台独立前缀（OpenAI 兼容 /embeddings）；留空则复用 llm.baseUrl
    // 硅基流动免费向量：https://api.siliconflow.cn/v1
    baseUrl: process.env.LLM_EMBED_BASE_URL || process.env.LLM_BASE_URL || '',
    // 向量平台独立 Key；留空则复用 llm.apiKey。Key 只走环境变量，不写入代码/不提交 Git
    apiKey: process.env.LLM_EMBED_API_KEY || process.env.LLM_API_KEY || '',
    // 硅基免费：BAAI/bge-m3（1024 维，8192 上下文）/ BAAI/bge-large-zh-v1.5（1024 维）
    model: process.env.LLM_EMBED_MODEL || 'BAAI/bge-m3',
    // 输出压缩维度；0 / 空则请求不带 dimensions 字段（bge 系列固定 1024 维，不支持压缩）
    dimensions: Number(process.env.LLM_EMBED_DIMENSIONS || 0),
    timeoutMs: Number(process.env.LLM_EMBED_TIMEOUT_MS || 10000),
  },
  // 限时模式参数（阶段五 5.4）：由后端统一下发，前端不写死数字，改这里即生效。
  // real：贴近企业 AI 面试节奏——准备 30s + 作答 120s + 追问 60s，整场 25min 上限；
  // training：不限时（全 0 表示不启用倒计时），与阶段四行为一致。
  timing: {
    real: {
      prepareSec: Number(process.env.TIMING_PREPARE_SEC || 30),
      answerSec: Number(process.env.TIMING_ANSWER_SEC || 120),
      followUpSec: Number(process.env.TIMING_FOLLOWUP_SEC || 60),
      totalSec: Number(process.env.TIMING_TOTAL_SEC || 1500),
    },
    training: { prepareSec: 0, answerSec: 0, followUpSec: 0, totalSec: 0 },
  },
  // 语音转写（ASR）：可选增强通道。刻意不复用 llm 的 baseUrl/apiKey——
  // 多数对话模型平台不提供 /audio/transcriptions，复用会让每次录音都白等一次超时。
  // 未显式配置 ASR_BASE_URL 与 ASR_API_KEY 时直接返回空文本，前端自动回退。
  asr: {
    baseUrl: process.env.ASR_BASE_URL || '',
    apiKey: process.env.ASR_API_KEY || '',
    model: process.env.ASR_MODEL || 'whisper-1',
    timeoutMs: Number(process.env.ASR_TIMEOUT_MS || 20000),
    // 单条作答录音上限，超过直接拒收并让前端回退文字输入
    maxSize: Number(process.env.ASR_MAX_SIZE || 10 * 1024 * 1024),
  },
}
