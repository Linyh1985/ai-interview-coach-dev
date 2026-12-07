# AI 模拟面试教练

前后端分离的多轮模拟面试应用，打通 **「简历解析 → 向量检索选题 → 状态机多轮对话 → 四维评估报告」** 闭环，提供 H5 与微信小程序双端。出题、推进与评分由规则引擎和检索结果控制；外部大模型 API 仅用于生成个性化追问、报告点评与改进建议，任一调用失败都会自动回退规则模板，主流程不中断。

![演示：追问实时生成 + 评估报告](docs/demo.gif)

## ✨ 功能亮点

- **账号与落库**：注册、密码登录、微信静默登录（开发环境 mock openid），JWT 鉴权、密码加密；账号、简历、面试场次、问答记录与评估报告存入 SQLite，服务重启后历史不丢失。
- **向量检索选题**：简历与题库分别向量化，存入内存向量库按余弦相似度 Top-K 检索；题目按技术开发 / 销售商务 / 新媒体运营 / 通用行为分组，先按岗位方向召回匹配题、再叠加通用行为题，并按技术 / 项目 / 行为题型配额选题。向量层优先调用外部向量模型（OpenAI 兼容 `/embeddings`），不可用时回退本地「哈希 + 近义词归一」向量。
- **多轮状态机对话**：以 `sessionId` 维护会话状态机；命中追问触发词时就地追问；回答未达到实质展开标准（字数不足或未命中实质关键词）时先温和引导一次，再推进到下一题。追问话术由外部大模型 API 结合简历与多轮上下文生成；模型可在规则护栏内调用有限后端工具（读取历史画像、检索本场候选题）作为接地素材，未调用或工具不可用时回退纯文本与既有规则话术。
- **能力评估**：结合 STAR 结构、数字指标、岗位关键词、追问次数与作答长度（字数仅作轻微贡献并封顶）等行为特征，生成「逻辑表达 / 专业度 / 项目深度 / 抗压能力」评分，配 ECharts 雷达图、弱点分析与针对性练习计划；报告点评与改进建议由模型结合本场回答生成。使用语音作答时额外给出「表达流畅度」第五维，由语速、停顿次数、平均停顿时长、填充词密度四项规则指标算出，模型不参与改分，文字作答不显示该维度。
- **语音作答（增强通道）**：按住说话录音，松手后可回放、重录再发送；音频优先交后端转写，后端未配置或转写失败时回退浏览器识别结果，两者都拿不到文字则提示改用输入框。面试官提问可语音播报并随时开关。语音全程不阻塞答题，文字输入始终可用。
- **跨场次长期记忆**：沉淀用户反复偏弱的维度、高频缺失关键词与历史岗位；下次面试据此对相关题型加权选题，报告自动与上一场各维度分数对比，标出进步与待加强项。
- **简历解析与岗位推荐**：支持文本简历与中文 PDF 上传抽取；后端按「直接命中 + 语义关联加权」双轨制推荐岗位，可一键用推荐岗位开始面试。
- **按 JD 定向出题**：把目标岗位的招聘 JD 整段粘进来，后端先压成结构化要求（硬性 / 加分 / 关键词 / 职责），每条要求先落回 JD 原句再使用；出题改成「岗位要求 × 简历证据」交叉：既深挖简历里对得上的项目，也专门出 1–2 道「JD 要求了、简历没写」的缺口题（不够时按未覆盖要求补齐），追问优先追缺口。不填 JD 或解析失败时，自动回到原来的简历选题链路。
- **岗位匹配度**：贴了 JD 的场次，报告首屏给出满足 / 部分满足 / 未体现三档判定，每条结论必须能指回简历原文，找不到原文的一律按「未体现」计，不给虚高总分。
- **限时双模式**：训练模式不限时；真实模式先给 30 秒准备时间（可提前开始），每题 2 分钟、追问 1 分钟，整场 25 分钟封顶；单题超时自动提交已输入内容并进入下一题，整场到点直接收尾出报告。时限由后端 `config.timing` 下发，前端不写死。
- **战绩分享**：报告页可一键生成竖版分享图（Canvas 现画，无第三方依赖），只含分数与匹配度结论、不含简历原文，另附一段可直接复制的文案。
- **调用可观测**：每次模型调用记一条日志（场景、模型、耗时、token 长度、成败原因），本地 `scripts/export_sessions.js` 能按场景统计次数与平均耗时；写日志失败不影响主流程。
- **探活接口**：`GET /api/health` 公开返回服务版本、运行时长与模型配置是否就绪，部署平台与本地脚本不用登录就能探活。
- **流式对话**：追问话术经 SSE 边生成边下发，首字约 1 秒可见，不需要等整段生成完；连接中断或模型不可用时自动回退规则话术，已生成的内容照常保留。
- **降级兜底**：简历为空、检索无结果或流程抛错时自动降级到默认题库，保证面试流程一定能走完。
- **逐题复盘**：报告生成后按题给出「参考答法要点 + 本次遗漏要点」。模型只负责对照作答写要点，不改分数；结果缓存在会话里，同一场次重复打开不重复调用模型。

## 🧰 技术栈

| 类别 | 技术 |
| :--- | :--- |
| 后端框架 | Node.js + Express 5 |
| 数据库 | sql.js（SQLite），防抖落盘到 `data/interview.db` |
| 鉴权 | jsonwebtoken（JWT）+ bcryptjs 密码哈希 |
| 后端文件解析 | multer（内存接收）+ pdf-parse（中文 PDF 文本抽取） |
| H5 前端 | Vue 3 + Composition API（`<script setup>`） |
| H5 UI / 路由 | Vant 4（按需引入）+ Vue Router 4（history 模式） |
| H5 HTTP | Axios（统一实例、超时控制、错误拦截）；流式对话用原生 fetch 读 SSE |
| 流式传输 | SSE（`text/event-stream`），Nginx 侧关闭代理缓冲 |
| 容器化 | Docker + docker-compose（后端 Node 镜像、前端 Nginx 镜像） |
| 小程序 | uni-app（Vue3 + Vite） |
| 图表可视化 | ECharts 6（按需引入雷达图；小程序端经 uni-echarts 接入） |
| 向量检索 | 外部向量模型（OpenAI 兼容 `/embeddings`）+ 本地哈希向量兜底；内存向量库余弦 Top-K |
| 语音 | 浏览器 MediaRecorder 录音 + Web Speech 识别（H5 兜底）+ speechSynthesis 播报；后端可选 OpenAI 兼容 `/audio/transcriptions` 转写 |
| 跨域 | CORS 中间件（生产按 `CORS_ORIGIN` 白名单）+ Vite devServer 代理 |

## 📁 项目结构

```text
.
├── shop-server/                  # 后端 Node.js + Express
│   ├── server.js                 # 服务入口 + 全部 API 接口
│   ├── config.js                  # 环境变量配置（对话 / 向量模型分段）
│   ├── db.js                     # sql.js SQLite 初始化与落盘
│   ├── authService.js             # 注册、登录、微信登录、资料查询
│   ├── authMiddleware.js          # JWT 鉴权中间件
│   ├── sessionService.js         # 简历 / 场次 / 问答 / 报告落库
│   ├── profileService.js         # 跨场次长期画像：薄弱维度 / 缺失关键词 / 历史分数聚合
│   ├── interviewData.js            # 题库模板与动态追问剧本
│   ├── resumeParser.js            # 简历解析：技能词典匹配 → 岗位画像
│   ├── semanticMatch.js          # 关键词字面优先 + 语义相似度兜底匹配
│   ├── embedding.js               # 本地哈希向量（降级兜底）
│   ├── vectorStore.js             # 内存向量库：余弦相似度 Top-K
│   ├── embeddingClient.js         # 外部向量模型封装（失败回退本地向量）
│   ├── llmClient.js               # 对话模型封装：文案生成 + 护栏内工具调用闭环（失败回退规则话术）
│   ├── toolRegistry.js            # 工具注册表：画像读取 / 候选题检索（schema + 执行函数）
│   ├── llmPrompts.js              # 追问 / 点评 / 建议场景提示词模板
│   ├── jdParser.js                # 岗位 JD 结构化：一次抽取压成硬性 / 加分 / 关键词 / 职责
│   ├── jobMatcher.js              # 岗位匹配度：三档判定 + 简历原文证据校验
│   ├── questionGenerator.js       # 生成式出题：按简历与 JD 出题，带三档追问方向与缺口题
│   ├── llmCallLog.js              # 模型调用日志：场景 / 耗时 / 成败，写失败不阻塞业务
│   ├── pdfResumeParser.js         # 后端 PDF 文本抽取
│   ├── speechMetrics.js           # 语音指标：语速 / 停顿 / 填充词 → 表达流畅度
│   ├── asrClient.js               # 语音转写封装（未配置或失败返回空文本，前端回退）
│   └── Dockerfile                 # 后端镜像（Node + Express）
│
├── vite-project/                  # H5 前端（Vue 3 + Vant）
│   ├── src/
│   │   ├── router/                # 路由：/login、/（开考）、/ai、/report、/history（/upload 已重定向到 /）
│   │   ├── utils/                 # Axios 封装、登录态存取
│   │   └── views/                 # Home / ResumeUpload / AiChat / Report / History / Login
│   ├── .env.development / .env.production
│   ├── vite.config.js             # 端口 5173 + /api 代理到 3000
│   ├── nginx.conf                 # 容器内静态托管 + /api 反代（关闭缓冲以支持流式）
│   ├── Dockerfile                 # 前端构建 + Nginx 运行
│   └── package.json
│
├── mini-program/                  # 微信小程序（uni-app Vue3）
│   ├── src/pages/                 # login / home / upload / ai / report / history
│   ├── src/utils/                 # request / api / auth / config
│   ├── vite.config.js
│   └── package.json
│
├── scripts/                      # 回归 / 冒烟 / 探测 / 本地测试脚本
│   ├── start_local.ps1           # 一键起前后端，打印同学可访问的局域网地址
│   ├── export_sessions.js        # 把题库、问答、模型耗时导成 CSV（含 llm_calls）
│   └── eval/                     # 离线评测：fixtures.json + run_eval.js
├── data/                         # 本地数据库（不提交 Git）+ 测试样例 PDF
├── docker-compose.yml            # 一条命令起前后端
├── .env.compose.example          # 容器部署环境变量示例（复制为 .env 后填写）
├── .env.example                  # 后端环境变量示例（复制为 .env 后填写）
└── LICENSE
```

## 🐳 容器化部署

不装 Node 环境也能跑，一条命令起前后端。镜像内后端跑 Express，前端由 Nginx 托管静态资源并把 `/api` 反代到后端。

```bash
# 1. 准备环境变量（JWT_SECRET 必填，后端在 production 下没有默认值）
cp .env.compose.example .env

# 2. 构建并启动
docker compose up -d --build

# 3. 访问
http://localhost:8080
```

数据库通过 `./data:/app/data` 挂载到宿主机，重建容器不会丢历史记录。Nginx 配置里对 `/api/` 关闭了 `proxy_buffering`，否则 SSE 会被缓存在代理层，逐字效果会退化成整段闪现。

当前机器未安装 Docker，以上命令尚未在本机实跑；前端 `npm run build` 与后端流式接口均已单独验证通过。

## ☁️ 线上部署

当前已部署的一套环境：

| 端 | 地址 | 平台 |
| --- | --- | --- |
| H5 前端 | https://linyh1985.github.io/ | GitHub Pages（静态） |
| 后端 API | https://ai-interview-coach-dev-18717.containers.snapdeploy.app | SnapDeploy（容器，免费档） |

### 后端部署（SnapDeploy）

1. 连接仓库 `Linyh1985/ai-interview-coach-dev`，分支 `main`，Dockerfile 用仓库根的 `Dockerfile`，端口 `3000`。
2. 环境变量至少 8 条：`JWT_SECRET`、`LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`、`LLM_EMBED_BASE_URL`、`LLM_EMBED_API_KEY`、`LLM_EMBED_MODEL`、`CORS_ORIGIN=*`。
3. 平台若提示「检测到的服务依赖关系 → PostgreSQL」，选「我使用的是外部/托管的 PostgreSQL」即可跳过，**不要购买附加组件**——项目用的是 sql.js 文件数据库，没有任何 Postgres 驱动。

### 前端部署（GitHub Pages）

```powershell
cd vite-project
$env:VITE_API_BASE_URL='https://ai-interview-coach-dev-18717.containers.snapdeploy.app/api'
npm run build
```

把 `dist/` 内容推到 `linyh1985.github.io` 仓库的 `main` 分支。根目录必须带两样东西：

- `.nojekyll`：禁用 Jekyll，否则 `_` 开头的资源目录会被忽略；
- `404.html`：直接从 `index.html` 复制一份，兜底 Vue Router 的 history 路由，否则直接打开 `/report` 这类路径会 404。

### 免费档的两个限制

1. **容器会休眠**：15 分钟无访问后休眠，冷启动 60–90 秒，期间接口返回 503，前端首次请求要等一会儿。
2. **重启会清空数据**：免费档没有持久卷，`/app/data/interview.db` 随容器重建重置，账号、历史会话、报告全部丢失。演示前先注册好账号，要留档的报告当场点「导出 PDF」。

### 重新部署

- 改后端：推 `main` 分支后在 SnapDeploy 点重新部署（免费档每天 10 次额度，失败的构建也计入）。
- 改前端：重新 `npm run build`，把新的 `dist/` 推到 `linyh1985.github.io` 仓库。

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

在微信开发者工具导入 `mini-program/dist/dev/mp-weixin` 目录；本地联调在「详情 → 本地设置」勾选「不校验合法域名 / web-view / TLS / HTTPS」。

## 🔌 接口清单

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| POST | `/api/auth/register` | 注册账号 |
| POST | `/api/auth/login` | 密码登录 |
| POST | `/api/auth/wechat-login` | 微信静默登录（开发环境 mock openid） |
| GET | `/api/auth/profile` | 当前用户资料（需登录） |
| GET | `/api/llm/status` | 对话 / 向量模型配置状态自检（不返回 Key 明文） |
| POST | `/api/interview/start` | 简历解析 + 检索选题，创建会话 |
| POST | `/api/chat` | 多轮对话与动态追问（一次性返回） |
| POST | `/api/chat/stream` | 同上，SSE 流式返回：`meta` → `delta`（可多次）→ `done` |
| POST | `/api/report` | 四维评分、弱点分析与练习计划 |
| POST | `/api/reset` | 重置当前会话 |
| GET | `/api/sessions` | 当前用户历史场次列表 |
| GET | `/api/sessions/:sid` | 单场问答明细（按用户归属过滤） |
| POST | `/api/match-jobs` | 岗位推荐 |
| POST | `/api/resume/parse-pdf` | 上传 PDF 简历并抽取文本 |

## 🔐 密钥与安全

- 复制 `shop-server/.env.example` 为 `shop-server/.env` 后填写；`.env` 已被 `.gitignore` 排除，**不提交 Git、不进前端**。
- 对话模型与向量模型可分别配置 `baseUrl / apiKey / model`；未单独配置向量配置时复用对话模型配置。
- Key 由本人申请，仅保存在后端环境变量；日志与状态自检不打印明文 Key。
- 登录 / 注册 / 微信登录接口按 IP 限流（1 分钟 10 次），超限返回 429。

## 🧪 自测脚本

| 脚本 | 用途 |
| :--- | :--- |
| `scripts/smoke_chat.js` | 主链路冒烟：注册 → 选题 → 开场 → 多轮作答 → 报告 → 跨用户 404 |
| `scripts/regression.js` | 后端全链路命令行回归 |
| `scripts/verify_memory.js` | 跨场次记忆验证：同账号两场，核对第二场报告的历史对比与差值 |
| `scripts/probe_tools.js` | 工具调用协议连通性实测：tool_calls 返回、参数合法性、寒暄不滥调、回填继续输出 |
| `scripts/probe_agent_loop.js` | 后端工具闭环验证：工具函数单测 + 真实会话观察工具调用情况 |
| `scripts/start_local.ps1` | 一键起前后端并打印局域网地址（手机同热点可访问） |
| `scripts/export_sessions.js` | 导出 sessions / messages / llm_calls 与汇总统计，做成本与耗时分析 |
| `scripts/eval/run_eval.js` | 离线评测：21 条固定用例跑完出指标与报告（`docs/离线评测报告.md`） |

跑脚本前先启动后端（除向量直连探测外均依赖 `http://127.0.0.1:3000`）。

## 📚 文档

- `docs/离线评测报告.md`：21 条用例的基线指标、修掉的 4 个问题与仍存在的局限
- `docs/可用性测试手册.md`：真人测试的任务脚本、记录表、SUS 问卷与分级口径
- `docs/阶段六-缺口题教学闭环方案.md`：缺口题「测—诊—练—再测」的三个方案与推荐路径

## 📄 License

MIT © 林昱宏
