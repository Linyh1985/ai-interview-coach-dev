# AI 模拟面试教练

前后端分离的多轮模拟面试应用，打通 **「简历解析 → 向量检索选题 → 状态机多轮对话 → 四维评估报告」** 闭环，提供 H5 与微信小程序双端。出题、推进与评分由规则引擎和检索结果控制；外部大模型 API 仅用于生成个性化追问、报告点评与改进建议，任一调用失败都会自动回退规则模板，主流程不中断。

## ✨ 功能亮点

- **账号与落库**：注册、密码登录、微信静默登录（开发环境 mock openid），JWT 鉴权、密码加密；账号、简历、面试场次、问答记录与评估报告存入 SQLite，服务重启后历史不丢失。
- **向量检索选题**：简历与题库分别向量化，存入内存向量库按余弦相似度 Top-K 检索；题目按技术开发 / 销售商务 / 新媒体运营 / 通用行为分组，先按岗位方向召回匹配题、再叠加通用行为题，并按技术 / 项目 / 行为题型配额选题。向量层优先调用外部向量模型（OpenAI 兼容 `/embeddings`），不可用时回退本地「哈希 + 近义词归一」向量。
- **多轮状态机对话**：以 `sessionId` 维护会话状态机；命中追问触发词时就地追问；回答未达到实质展开标准（字数不足或未命中实质关键词）时先温和引导一次，再推进到下一题。追问话术可由外部大模型 API 结合简历与多轮上下文生成；模型可在规则护栏内调用有限后端工具（读取历史画像、检索本场候选题）作为接地素材，未调用或工具不可用时回退纯文本与既有规则话术。
- **四维能力评估**：结合 STAR 结构、数字指标、岗位关键词、追问次数与作答长度（字数仅作轻微贡献并封顶）等行为特征，生成「逻辑表达 / 专业度 / 项目深度 / 抗压能力」评分，配 ECharts 雷达图、弱点分析与针对性练习计划；报告点评与改进建议可由模型结合本场回答生成。
- **跨场次长期记忆**：沉淀用户反复偏弱的维度、高频缺失关键词与历史岗位；下次面试据此对相关题型加权选题，报告自动与上一场各维度分数对比，标出进步与待加强项。
- **简历解析与岗位推荐**：支持文本简历与中文 PDF 上传抽取；后端按「直接命中 + 语义关联加权」双轨制推荐岗位，可一键用推荐岗位开始面试。
- **降级兜底**：简历为空、检索无结果或流程抛错时自动降级到默认题库，保证面试流程一定能走完。

## 🧰 技术栈

| 类别 | 技术 |
| :--- | :--- |
| 后端框架 | Node.js + Express 5 |
| 数据库 | sql.js（SQLite），防抖落盘到 `data/interview.db` |
| 鉴权 | jsonwebtoken（JWT）+ bcryptjs 密码哈希 |
| 后端文件解析 | multer（内存接收）+ pdf-parse（中文 PDF 文本抽取） |
| H5 前端 | Vue 3 + Composition API（`<script setup>`） |
| H5 UI / 路由 | Vant 4（按需引入）+ Vue Router 4（history 模式） |
| H5 HTTP | Axios（统一实例、超时控制、错误拦截） |
| 小程序 | uni-app（Vue3 + Vite） |
| 图表可视化 | ECharts 6（按需引入雷达图；小程序端经 uni-echarts 接入） |
| 向量检索 | 外部向量模型（OpenAI 兼容 `/embeddings`）+ 本地哈希向量兜底；内存向量库余弦 Top-K |
| 跨域 | CORS 中间件 + Vite devServer 代理 |

## 📁 项目结构

```text
.
├── shop-server/                  # 后端 Node.js + Express
│   ├── server.js                 # 服务入口 + 全部 API 接口
│   ├── config.js                 # 环境变量配置（对话 / 向量模型分段）
│   ├── db.js                     # sql.js SQLite 初始化与落盘
│   ├── authService.js            # 注册、登录、微信登录、资料查询
│   ├── authMiddleware.js         # JWT 鉴权中间件
│   ├── sessionService.js         # 简历 / 场次 / 问答 / 报告落库
│   ├── profileService.js         # 跨场次长期画像：薄弱维度 / 缺失关键词 / 历史分数聚合
│   ├── interviewData.js          # 题库模板与动态追问剧本
│   ├── resumeParser.js            # 简历解析：技能词典匹配 → 岗位画像
│   ├── embedding.js               # 本地哈希向量（降级兜底）
│   ├── vectorStore.js             # 内存向量库：余弦相似度 Top-K
│   ├── embeddingClient.js         # 外部向量模型封装（失败回退本地向量）
│   ├── llmClient.js               # 对话模型封装：纯文本文案生成 + 护栏内工具调用闭环（失败回退规则话术）
│   ├── toolRegistry.js             # 工具注册表：画像读取 / 候选题检索（schema + 执行函数）
│   ├── llmPrompts.js              # 追问 / 点评 / 建议场景提示词模板
│   └── pdfResumeParser.js         # 后端 PDF 文本抽取
│
├── vite-project/                  # H5 前端（Vue 3 + Vant）
│   ├── src/
│   │   ├── router/                # 路由：/login、/、/upload、/ai、/report、/history
│   │   ├── utils/                # Axios 封装、登录态存取
│   │   └── views/                # Home / ResumeUpload / AiChat / Report / History / Login
│   ├── .env.development / .env.production
│   ├── vite.config.js            # 端口 5173 + /api 代理到 3000
│   └── package.json
│
├── mini-program/                  # 微信小程序（uni-app Vue3）
│   ├── src/pages/                # login / home / upload / ai / report / history
│   ├── src/utils/                # request / api / auth / config
│   ├── vite.config.js
│   └── package.json
│
├── scripts/                      # 回归 / 冒烟 / 探测脚本（见下方说明）
├── data/                         # 本地数据库（不提交 Git）+ 测试样例 PDF
├── .env.example                  # 后端环境变量示例（复制为 .env 后填写）
└── LICENSE
```

## 🏃 本地运行

需要分别启动后端与前端。

### 1. 启动后端（先启动）

```bash
cd shop-server
npm install
npm start
# 终端输出「后端服务已启动：http://localhost:3000」即成功
```

### 2. 启动 H5

```bash
cd vite-project
npm install
npm run dev
# 终端输出「Local: http://localhost:5173/」即成功
```

浏览器访问 <http://localhost:5173/> 即可体验完整流程。

### 3. 运行微信小程序

```bash
cd mini-program
npm install
npm run dev:mp-weixin
```

在微信开发者工具导入 `mini-program/dist/dev/mp-weixin` 目录；本地联调在「详情 → 本地设置」勾选「不校验合法域名 / web-view / TLS / HTTPS」。本地后端地址只有本机能访问，真机与上线前需替换为公网 HTTPS 域名。

## 🔌 接口清单

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| POST | `/api/auth/register` | 注册账号 |
| POST | `/api/auth/login` | 密码登录 |
| POST | `/api/auth/wechat-login` | 微信静默登录（开发环境 mock openid） |
| GET | `/api/auth/profile` | 当前用户资料（需登录） |
| GET | `/api/llm/status` | 对话 / 向量模型配置状态自检（不返回 Key 明文） |
| POST | `/api/interview/start` | 简历解析 + 检索选题，创建会话 |
| POST | `/api/chat` | 多轮对话与动态追问 |
| POST | `/api/report` | 四维评分、弱点分析与练习计划 |
| POST | `/api/reset` | 重置当前会话 |
| GET | `/api/sessions` | 当前用户历史场次列表 |
| GET | `/api/sessions/:sid` | 单场问答明细（按用户归属过滤） |
| POST | `/api/match-jobs` | 岗位推荐 |
| POST | `/api/resume/parse-pdf` | 上传 PDF 简历并抽取文本 |

## ⚙️ 环境变量与密钥

- 复制 `shop-server/.env.example` 为 `shop-server/.env` 后填写；`.env` 已被 `.gitignore` 排除，**不提交 Git、不进前端**。
- 对话模型与向量模型可分别配置 `baseUrl / apiKey / model`；未单独配置向量配置时复用对话模型配置。
- Key 由本人申请，仅保存在后端环境变量；日志与状态自检不打印明文 Key。
- `NODE_ENV=production` 时必须显式配置 `JWT_SECRET`，否则后端拒绝启动；生产跨域由 `CORS_ORIGIN`（逗号分隔白名单）控制，未配置则不允许跨域。登录 / 注册 / 微信登录接口按 IP 限流（1 分钟 10 次），超限返回 429。

## 🧪 测试与探测脚本

| 脚本 | 用途 |
| :--- | :--- |
| `scripts/smoke_chat.js` | 主链路冒烟：注册 → 选题 → 开场 → 多轮作答 → 报告 → 跨用户 404 |
| `scripts/regression.js` | 后端全链路命令行回归 |
| `scripts/test_cn_pdf.js` | 中文样例 PDF 上传抽取复验 |
| `scripts/verify_lm.js` | 对话模型骨架与规则主流程验证 |
| `scripts/verify_lm_live.js` | 对话模型直连实测 |
| `scripts/verify_lm_wrap.js` | 封装层三场景真实调用实测 |
| `scripts/verify_embed_live.js` | 向量模型直连探测：维度、同类 / 异类余弦 |
| `scripts/verify_memory.js` | 跨场次记忆验证：同账号两场，核对第二场报告的历史对比与差值 |
| `scripts/probe_tools.js` | 工具调用协议连通性实测：tool_calls 返回、参数合法性、寒暄不滥调、回填继续输出 |
| `scripts/probe_agent_loop.js` | 后端工具闭环验证：工具函数单测 + 真实会话观察 llmTools 调用情况 |

跑脚本前先启动后端（除向量直连探测外均依赖 `http://127.0.0.1:3000`）。

## 📌 实现边界与可扩展方向

- 题目选取、流程推进、四维评分仍由规则引擎与检索结果决定；外部模型承担文案生成（追问、点评、建议），并可在护栏内调用有限工具取接地素材，不参与自主决策。
- 模型任一调用失败（未配置 Key、超时、限流、报错、结构不符、工具执行失败）都回退规则模板；向量模型不可用时回退本地哈希向量。
- 已实现规则版跨场次记忆：画像聚合反复偏弱的维度与高频缺失关键词，用于下次选题加权；报告自动与上一场各维度分数对比，标出进步与待加强项。
- 已落地最小工具调用：模型可读取历史画像、检索本场候选题；仍未实现模型自主规划、多工具编排闭环与深度反思迭代。
- 待扩展方向：模型自主规划下一步动作、多工具编排闭环、深度反思迭代、语音转文字（ASR）、公网部署（备案域名、HTTPS、小程序合法域名、数据库备份）。

### 当前已知限制（毕设演示阶段取舍）

- 历史列表后端已支持 `limit / offset` 分页参数并回传 `total`；前端暂为一次加载，场次较多时再接「加载更多」。
- 报告为同步生成，已做报告缓存（重复查看不重复调用模型、不重复计入画像）；尚未做异步任务化 + 轮询，报告页体积主要来自 ECharts。
- sql.js 为内存库 + 200ms 防抖落盘，异常强退可能丢失防抖窗口内最后一次写入；正式部署建议替换为服务端数据库并定时备份。
- 本项目未实现模型自主规划、工具编排等智能体能力，对外介绍时请按上述实际边界表述。

## 📄 License

MIT © 林昱宏
