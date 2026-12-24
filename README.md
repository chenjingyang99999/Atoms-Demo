# Atoms Demo — 智能体驱动的「对话即应用」生成器

输入一句自然语言需求，一个多步骤智能体在浏览器里实时展示它的思考与工作过程（理解需求 → 制定计划 → 编写代码 → 产物自检），最终产出一份**自包含的单文件 HTML 应用**，可直接预览、继续改稿、一键分享。

> Next.js App Router + DeepSeek LLM · 前后端均跑在一个 Next.js 项目里

## 功能

- **一句话生成完整应用**：落地页 / 小工具 / 小游戏，产物是零依赖、双击即开的单文件 HTML（inline CSS/JS，无外部构建）。
- **Agent 过程可视化**：生成过程不是黑盒「转圈」，左侧时间线逐步点亮理解/计划/编码/自检四步，含 token 计数与耗时。
- **多轮改稿**：产物生成后继续对话（"把主题色改成暗黑"、"加一个 BMI 计算历史记录"），智能体增量修改现有代码；模型若原样返回旧版本会被判定失败并强制重写。
- **服务端沙箱运行验收**：产物保存前在 jsdom 隔离环境中真实执行脚本、采集运行时异常、自动点击主操作按钮做交互冒烟，不通过则回灌错误自动修复并复验。
- **预览错误自修复闭环**：预览 iframe 内注入运行时错误监控（`window.onerror` postMessage 上报），检测到报错自动调用 `/api/fix` 让 LLM 修复并重渲染，最多 2 轮。
- **分享链接**：每个应用可生成只读公开链接 `/share/[id]`，无需登录即可访问。
- **版本历史与回滚**：每次生成/改稿/修复都存版本快照，可一键回滚任意历史版本。
- **持久化**：SQLite（sql.js，WASM 实现零原生依赖，任何机器 `pnpm install` 即可跑）。存储层为 Repo 接口，可整体替换为 Supabase 而上层代码零改动。

## 安全与成本设计（核心取舍）

- **密钥只在服务端**：DeepSeek Key 存于服务端 `.env.local`，通过 `/api/generate` 服务端路由调用，**绝不出现在前端 bundle**（已验证构建产物）。
- **预览沙箱**：产物在 `sandbox` iframe 中渲染，与主应用隔离。
- **成本闸门**：匿名身份 + 自然日 30 次生成上限（`DAILY_LIMIT`），防止公开链接被刷爆。
- **诚实报错**：未配置 Key 时返回明确的 503 `NO_KEY` 提示，而不是渲染假页面冒充生成结果。

## 产物验收：服务端沙箱运行 + 运行时修复

生成不是「写出来就直接存」，而是一条可验证的验收链路：

1. **静态审计**（`lib/html.ts` → `auditHtml`）：检查 HTML 结构闭合、是否引用外部 CDN/外链资源（产物必须完全内联、断网可运行）、按钮与空链接是否绑定事件。
2. **服务端沙箱运行**（`lib/runtime-check.ts` → `runHtmlInSandbox`）：把产物放进 jsdom 隔离环境**真实执行**——不加载任何外部资源、不访问网络；执行内联脚本，采集未捕获异常、`window.onerror` 与 `console.error`；随后对主要交互控件做**点击冒烟**（自动填写输入框 → 点击主操作按钮 → 断言 DOM 是否产生可见变化），输出运行时验收报告（耗时、交互通过项、问题列表）。
3. **运行时自动修复**：验收不通过时，把运行时错误回灌给 LLM 做定向修复，修复后重新执行静态审计与沙箱验收，只有问题数下降才采纳新版本。
4. **修复链路同样过沙箱**（`/api/fix`）：浏览器侧上报错误后，服务端同样先取修复前基线，再做**单次**修复 + **单次**沙箱复验；只有运行时问题严格减少且静态审计不变差才采纳，否则回退保留原版本；同一版本 + 同一错误指纹只尝试一次（记录在消息元数据中），并配合进程内并发锁与前端 2 轮硬上限，不会陷入反复修复的死循环。
5. **结论可追溯**：验收报告（耗时、交互通过项、修复前后问题数）随 Agent 步骤和消息元数据一起落库，前端时间线展示每一步耗时与验收结论。

浏览器侧还有一层兜底：预览 iframe 注入错误监控（`window.onerror` → `postMessage`），发现运行时报错自动调用 `/api/fix` 修复并重渲染（最多 2 轮）；产物更新时会清空旧版本尚未触发的错误聚合，避免用旧错误去修新版本。

## 工程取舍：没有服务器资源 vs 有服务器资源

本项目在开发阶段**没有云主机 / 容器资源，全程使用免费资源**：部署选 EdgeOne Pages 免费套餐（Serverless），存储选 Supabase 免费层 + 本地 SQLite WASM，唯一支出是 DeepSeek 推理按量计费（另有日 30 次与 `MAX_TOKENS` 封顶）。这一约束直接决定了产物验收方案的选择：

| 场景 | 沙箱验收方案 | 能做什么 / 代价 |
| --- | --- | --- |
| **当前：无服务器资源（免费资源）** | **jsdom 服务端沙箱**（`lib/runtime-check.ts`） | jsdom 是纯 JS 实现，随 EdgeOne 云函数一起打包运行，**零额外成本**即可完成大部分沙箱任务：隔离执行生成代码、捕获未捕获异常与 `console.error`、自动填写输入并点击主操作按钮做交互冒烟断言、8 秒超时防止死循环；真实浏览器的渲染结果由浏览器侧预览 iframe 呈现并上报错误兜底。局限：不是真浏览器内核，无法做真实 CSS 渲染、截图与视觉回归 |
| **如果有服务器资源** | **无头浏览器**（Playwright / Puppeteer + Chromium） | Chromium 体积与内存占用大，需要独立服务器或容器长期运行（有采购与运维成本）；换来的是真实浏览器渲染与 JS 引擎：可做截图存档、真实样式/布局校验、更完整的多步交互回放与视觉回归。现有静态审计、修复采纳规则（问题数下降才采纳、去重、并发锁、轮次上限）可直接复用，只需替换 `runHtmlInSandbox` 的实现 |

结论：在没有服务器资源时用 jsdom 拿到**成本为零、覆盖核心运行验收**的平衡点；有服务器后把执行器换成无头浏览器即可平滑升级，上游生成/修复链路不用改。

## 技术栈

- **框架**：Next.js 16 (App Router, Turbopack) + TypeScript + Tailwind CSS v4
- **LLM**：DeepSeek Chat（`deepseek-chat`），NDJSON 流式 Agent 步骤事件
- **产物验收**：jsdom 服务端沙箱（运行生成代码 + 交互冒烟；无服务器资源下的零成本方案，有服务器可升级为无头浏览器，见上文「工程取舍」）
- **持久化**：sql.js (SQLite WASM)，`data/atoms.db`
- **包管理**：pnpm

## 本地运行（三步）

```bash
pnpm install
cp .env.example .env.local   # 填入 DEEPSEEK_API_KEY=sk-...
pnpm dev
```

打开 http://localhost:3000，选一个模板卡片或直接输入需求即可。

> 不配置 Supabase 时默认使用本地 SQLite（`data/atoms.db`，零配置）。配置 `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` 后自动切换到 Supabase，代码零改动。

## 持久化：SQLite / Supabase

- **默认（本地开发）**：sql.js（SQLite WASM）落盘 `data/atoms.db`，项目 / 消息 / 版本 / 限流计数四张表。
- **线上：Supabase**。在 Supabase 控制台 SQL Editor 运行 [supabase/schema.sql](supabase/schema.sql) 建表，然后在环境变量配置 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`（仅服务端使用，不进前端）。
- 两个后端实现同一个 `Repo` 接口（`lib/store.ts`），对上层 API 路由完全透明。

## API 一览

| 路由 | 说明 |
| --- | --- |
| `POST /api/generate` | NDJSON 流式生成/改稿（Agent 步骤事件 + 最终产物） |
| `POST /api/fix` | 运行时错误自动修复 |
| `GET/POST /api/projects` | 项目列表 / 新建 |
| `GET/PATCH/DELETE /api/projects/[id]` | 项目详情（含消息与版本）/ 回滚 / 删除 |
| `POST /api/projects/[id]/share` | 生成公开分享链接 |

## 部署

```bash
pnpm build && pnpm start
```

线上运行在 EdgeOne Pages（Node 22 运行时，`/api/generate` 显式声明 `runtime = "nodejs"`），需要配置环境变量：`DEEPSEEK_API_KEY`、`SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`（`MAX_TOKENS` 默认 8192、`DAILY_LIMIT` 默认 30）。`jsdom` 随函数一起打包，用于服务端沙箱运行验收。

## 已知限制

- 产物固定为单文件 HTML（题目要求范围），不支持 React 多文件工程。
- 本地 SQLite 为内存库 + 落盘快照，不支持多实例；线上已切换 Supabase。
- 匿名身份存于 localStorage，换浏览器/清缓存会"换人"（限流与项目归属随之变化）。
