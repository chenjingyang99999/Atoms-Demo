# Jotbuild

**对话即应用** —— 用一句自然语言描述需求，智能体在浏览器里实时展示思考与工作过程，并产出一份可直接运行的完整 Web 应用。

> Next.js App Router · DeepSeek · NDJSON 流式 Agent · jsdom 服务端验收

## 它是什么

Jotbuild 是一个开源的「AI 应用生成器」。输入「帮我做一个番茄钟」「做一个带本地存储的待办清单」，多步骤智能体会依次完成 **理解需求 → 制定计划 → 编写代码 → 产物自检**，每一步都在左侧时间线里实时可见；右侧画布即时渲染出可直接交互的成品，并且支持继续用自然语言改稿。

产物是**零依赖的单文件 HTML**（内联 CSS/JS），双击即可打开，也可以一键生成只读分享链接。

## 功能

- **一句话生成完整应用**：落地页、小工具、小游戏，产物完全自包含，断网可运行。
- **Agent 过程可视化**：不是黑盒转圈，理解 / 计划 / 编码 / 自检四步逐步点亮，带 token 计数与耗时。
- **多轮改稿**：生成后继续对话（「换成暗色主题」「加一个历史记录」），智能体增量修改现有代码；模型若原样返回旧版会被判定无效并强制重写。
- **服务端运行验收**：产物保存前在 jsdom 隔离环境中真实执行脚本、采集运行时异常、自动填写输入并点击主操作按钮做交互冒烟，不通过则回灌错误定向修复并复验。
- **预览错误自修复**：预览 iframe 注入运行时错误监控，检测到报错自动修复并重渲染，最多 2 轮，且带错误指纹去重与并发锁，不会陷入死循环。
- **分享链接**：每个应用可生成只读公开链接 `/share/[id]`，无需登录即可访问，并附带提示词回放。
- **版本历史与回滚**：每次生成 / 改稿 / 修复都存快照，可回滚任意历史版本。
- **双存储后端**：本地 SQLite（sql.js WASM，零原生依赖），线上 Supabase（Postgres），通过环境变量切换，上层代码零改动。

## 架构

```
浏览器
 ├─ 首页：模板库 / 历史项目
 └─ 工作台 /project/[id]
     ├─ 左：消息流 + Agent 时间线（NDJSON 流式事件逐步点亮）
     └─ 右：PreviewCanvas（sandbox iframe 实时渲染 / 代码视图 / 新窗口）

服务端（Next.js Route Handlers）
 ├─ POST /api/generate   Agent 编排 + 流式输出 + 产物自检 + 落库
 ├─ POST /api/fix        运行时错误定向修复（同样过服务端沙箱复验）
 ├─ /api/projects[/id]   项目 / 消息 / 版本 CRUD 与回滚
 └─ POST /api/projects/[id]/share   生成分享 ID

存储层 Repo 接口
 ├─ Supabase（线上，PostgREST）
 └─ sql.js / SQLite（本地默认）
```

## 产物验收链路

生成不是「写出来就直接存」，落库前必须通过验收闸门：

1. **静态审计**（`lib/html.ts`）：检查 HTML 结构闭合、是否引用外部 CDN / 外链资源（产物必须完全内联）、按钮与空链接是否绑定事件。
2. **服务端沙箱运行**（`lib/runtime-check.ts`）：为每个任务创建独立的 DOM 沙箱（jsdom + 独立 V8 context），在隔离环境中真实执行产物脚本——不加载外部资源、不访问网络；采集未捕获异常与 `console.error`，随后自动填写输入框、点击主操作按钮，断言 DOM 是否产生可见变化。

超时与隔离纪律：产物脚本与交互事件都通过 `vm.runInContext` 在独立 context 中执行，并带硬超时（默认 2s），**同步死循环会被强制打断**；整体还有 8s 兜底超时，避免单次验收拖垮函数。

3. **验收闸门**：静态审计或沙箱运行验收未通过时，先回灌错误定向修复并复验一次；**仍然不通过则拒绝保存**——不写项目、不写版本，向前端返回明确失败原因，避免「带错误的版本照样入库」。
4. **修复链路同样过沙箱**（`/api/fix`）：浏览器侧上报错误后，服务端同样先取基线，再做单次修复 + 单次复验；只有问题数严格减少且静态审计不变差才采纳，否则回退原版本；同一版本 + 同一错误指纹只尝试一次，配合进程内并发锁与前端 2 轮上限，不会陷入反复修复的死循环。
5. **结论可追溯**：验收报告（耗时、交互通过项、问题列表）随消息元数据落库，可在时间线中追溯。

浏览器侧还有一层兜底：预览 iframe 注入错误监控（`window.onerror` → `postMessage`），发现运行时报错自动调用 `/api/fix` 修复并重渲染（最多 2 轮）；产物更新时会清空旧版本尚未触发的错误聚合，避免用旧错误去修新版本。

### 产物数据持久化（刷新不丢）

预览 iframe 保持**不开放 `allow-same-origin`**（避免产物代码触达主应用），因此产物内的 `localStorage` 在沙箱中不可直接用。做法是注入垫片：产物读写 `localStorage` 时，通过 `postMessage` 与父页面同步，由父页面按 `projectId` 持久化；渲染新 iframe 时再把快照注入回去。这样产物里的待办、设置等数据在**刷新页面后仍然存在**，同时沙箱隔离性没有被削弱。

## 工程取舍：没有服务器资源 vs 有服务器资源

本项目开发阶段**没有云主机 / 容器资源，全程使用免费资源**：部署用 EdgeOne Pages 免费套餐（Serverless），存储用 Supabase 免费层与本地 SQLite WASM，唯一支出是 LLM 推理按量计费（另有日限额与 `MAX_TOKENS` 封顶）。

| 场景 | 沙箱验收方案 | 能做什么 / 代价 |
| --- | --- | --- |
| **当前：无服务器资源** | **jsdom 服务端沙箱** | 纯 JS 实现，随云函数打包运行，**零额外成本**完成大部分沙箱职责：隔离执行脚本、采集异常、交互冒烟断言、超时防死循环；真实浏览器渲染由预览 iframe 呈现并上报错误兜底。局限：不是真浏览器内核，无法做真实 CSS 渲染、截图与视觉回归 |
| **有服务器资源** | **无头浏览器**（Playwright / Puppeteer + Chromium） | 真实浏览器内核，可做截图存档、样式布局校验、多步交互回放与视觉回归；代价是 Chromium 体积与内存大，需要独立服务器或容器长期运行。现有验收规则（问题数下降才采纳、去重、并发锁、轮次上限）可直接复用，只需替换执行器 |

结论：无服务器时用 jsdom 取得「成本为零 + 覆盖核心运行验收」的平衡点；有服务器后可平滑升级执行器，上游生成 / 修复链路无需改动。

## 技术栈

- **框架**：Next.js 16（App Router, Turbopack）+ TypeScript + Tailwind CSS v4
- **LLM**：DeepSeek Chat，NDJSON 流式 Agent 步骤事件
- **产物验收**：jsdom 服务端沙箱（运行生成代码 + 交互冒烟）
- **持久化**：Supabase（线上）/ sql.js SQLite WASM（本地）
- **部署**：EdgeOne Pages（Node 22 运行时）
- **包管理**：pnpm

## 本地运行

```bash
pnpm install
cp .env.example .env.local   # 想给用户免费试用就填一个 LLM_API_KEY=你的Key；不填也能用（用户在界面自配模型）
pnpm dev
```

打开 http://localhost:3000，选一个模板卡片或直接输入需求即可。

不配置 Supabase 时默认使用本地 SQLite（`data/jotbuild.db`，零配置）；配置 `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` 后自动切换，代码零改动。

### 大模型接入（内置模型 + 自定义模型，本地部署与线上部署行为一致）

**一、内置模型（站长提供 Key 与额度，用户免配置直接用）**

内置模型由仓库根目录的 [jotbuild.models.json](jotbuild.models.json) 声明（不含任何密钥，可放心提交）：

```json
{
  "providers": {
    "deepseek": {
      "label": "DeepSeek",
      "apiKeyEnv": ["LLM_API_KEY", "DEEPSEEK_API_KEY"],
      "baseURL": "https://api.deepseek.com/v1",
      "autoDiscover": true,
      "include": "^deepseek-",
      "exclude": "(embed|rerank|whisper|tts|audio|image)"
    }
  },
  "builtinModels": [
    { "provider": "deepseek", "model": "deepseek-flash", "label": "DeepSeek Flash", "badge": "Flash", "description": "默认推荐 · 响应快…", "dailyLimit": 30, "extraBody": { "thinking": { "type": "disabled" } } },
    { "provider": "deepseek", "model": "deepseek-v4-pro", "label": "DeepSeek Pro", "badge": "Pro", "description": "推理模型（已关闭思考）；复杂长输出可选，耗时较长", "dailyLimit": 10, "extraBody": { "thinking": { "type": "disabled" } } }
  ],
  "sync": { "ttlSeconds": 600 }
}
```

- **密钥仍然只在环境变量**：`apiKeyEnv` 指定从哪些环境变量读 Key（默认已配好 `LLM_API_KEY` / `DEEPSEEK_API_KEY`）；想接第二个厂商，只需加一段 provider + 对应的 `XXX_API_KEY` 环境变量 + `builtinModels` 条目，不需要改代码；
- **自动同步厂商模型更新**：`autoDiscover: true` 的厂商会按 `ttlSeconds`（默认 10 分钟）拉取 `/models` 接口，新上线的模型自动补进内置列表，已下线的自动发现模型自动消失；显式写在 `builtinModels` 里的模型始终保留；设置页有「⟳ 同步厂商最新模型」可手动立即刷新；
- **按模型独立限额**：每个内置模型有独立的每日次数上限（`dailyLimit`，不填则用 `DAILY_LIMIT`），按「匿名身份 + 自然日 + 模型」分开计数；用户自配模型不占站长额度；
- **默认模型 = `builtinModels` 列表第一个**（当前为 DeepSeek Flash）：同一条落地页需求实测，Flash 27s 产出 20KB、8 个交互控件；Pro 关闭思考后反而要 70s、交互控件只有 6 个，因此默认推荐 Flash，Pro 仅作为长输出备选保留；
- **关闭思考模式**：DeepSeek Pro / Flash 默认开启思考，代码生成时会额外消耗大量推理 token 导致明显变慢（落地页 Pro 开思考实测 5.2 分钟，线上函数无法承受；Pro 关思考 70s、Flash 27s），配置里用 `extraBody: { "thinking": { "type": "disabled" } }` 关闭；若所用模型不支持该参数，会自动去掉后重试一次；
- 若配置里没有任何可用 Key，会回退到旧的环境变量自动识别（`LLM_API_KEY` / `DEEPSEEK_API_KEY`，单模型）。

**二、自定义模型（BYOK，按服务商凭证管理，一个 Key 可启用多个模型）**

在首页右上角或对话页输入框上方点「⚙ 模型设置」→「自定义模型」标签页：

- 添加模型服务商：选厂商（或自动识别）、填 API Key（可选 Base URL / 名称），点「自动识别」获取该厂商可用模型列表，勾选要启用的模型（如 DeepSeek 的 Pro 和 Flash 可以同时勾选）；也支持手动填写模型名；
- 每个服务商卡片可：逐个勾选启用/停用模型、删除模型、「⟳ 刷新模型」把厂商新增的模型合并进来（新模型默认未启用，由你勾选）、手动添加模型、删除整个服务商；
- 支持「仅本次会话」（存 sessionStorage，关闭标签页即清除 Key）；
- 保存后即可在模型选择器（首页输入框旁 / 对话页输入框上方）分组切换：**内置模型** 与 **我的模型**。

**三、Key 安全模型（BYOK）**

- 用户填的 API Key **只保存在用户自己的浏览器**（localStorage / sessionStorage），不写入 Supabase / SQLite，不写日志，任何接口响应都不回显 Key（界面只展示打码后的 `sk-••••••abcd`）；
- 只有使用该模型生成 / 改稿 / 自动修复时，才随 HTTPS 请求体临时传给服务端，服务端只在本次请求内存里使用，请求结束即释放、不做跨请求缓存；选择内置模型时只传模型 id，不传任何 Key；
- 生成产物运行在无 `allow-same-origin` 权限的 sandbox iframe 中，读不到父页面的 localStorage；
- 自定义 Base URL 只允许 `https://` 公网地址（本地 Ollama 例外允许 `http://localhost`），避免服务端被用于请求内网地址；
- 因此无论本地部署还是线上部署，用户 Key 都不落服务端存储，两种部署行为完全一致。

相关实现：[lib/builtin-models.ts](lib/builtin-models.ts)（内置模型与自动同步）、[lib/providers.ts](lib/providers.ts)（厂商注册表）、[lib/llm-provider.ts](lib/llm-provider.ts)（探测与调用）、[lib/model-config.ts](lib/model-config.ts)（浏览器本地自定义模型存储，自动迁移旧版数据）、[lib/use-models.ts](lib/use-models.ts)（前端模型管理 Hook）。

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `LLM_API_KEY` | 内置模型厂商（默认 DeepSeek）的 Key，仅在服务端使用，不会进入前端 bundle；不填则没有内置模型，只能由用户自配模型 |
| `DEEPSEEK_API_KEY` | 旧变量名，作为 DeepSeek 内置模型的兜底 Key，仍兼容 |
| `LLM_PROVIDER` / `LLM_BASE_URL` / `LLM_MODEL` | 仅在 `jotbuild.models.json` 未配置任何内置模型时作为兜底自动识别使用 |
| `MAX_TOKENS` | 单次生成上限，默认 8192 |
| `DAILY_LIMIT` | 内置模型的默认每日次数上限（可被 `dailyLimit` 覆盖），默认 30；用户自配 Key 不占额度 |
| `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY` | 可选，配置后使用 Supabase 持久化 |

### API

| 路由 | 说明 |
| --- | --- |
| `POST /api/generate` | NDJSON 流式生成 / 改稿；`model` 为 `{ type:"builtin", id }` 或 `{ type:"custom", provider, baseURL, model, apiKey }` |
| `POST /api/fix` | 运行时错误自动修复（服务端沙箱复验后采纳）；同样支持 `model` |
| `GET /api/models` | 返回内置模型列表（展示名、标签、说明、每日限额、来源，不含 Key）；`?refresh=1` 立即同步厂商最新模型 |
| `POST /api/llm/probe` | 「自动识别」：用用户本次填写的 Key 探测厂商与可用模型（不落库、不写日志、不回显 Key） |
| `GET/POST /api/projects` | 项目列表 / 新建 |
| `GET/PATCH/DELETE /api/projects/[id]` | 项目详情（含消息与版本）/ 回滚 / 删除 |
| `POST /api/projects/[id]/share` | 生成公开分享链接 |

## 部署

```bash
pnpm build && pnpm start
```

线上运行在 EdgeOne Pages（Node 22 运行时，`/api/generate` 显式声明 `runtime = "nodejs"`），配置内置模型 Key（`LLM_API_KEY` / `DEEPSEEK_API_KEY`）以及 `SUPABASE_URL`、`SUPABASE_SERVICE_ROLE_KEY`；不配 Key 时访客也能通过「模型设置」用自己的 Key 生成。`jsdom` 随函数一起打包，用于服务端沙箱运行验收。[edgeone.json](edgeone.json) 已把云端函数超时设为 `cloudFunctions.maxDuration = 300` 秒；前端在流被中断（无 result/error）时会明确报错并标记步骤失败，不会再一直停在“编写代码”。

Supabase 首次使用需在 SQL Editor 执行 [supabase/schema.sql](supabase/schema.sql) 建表。

## 安全与成本设计

- **内置模型的 Key 只在服务端**：存于服务端环境变量，通过 Route Handler 调用，已验证构建产物中不含 Key，前端只看到模型名称、标签与限额。
- **用户自配模型的 Key 只在用户浏览器**：不上传数据库、不写日志、不回显；仅在请求期间经 HTTPS 临时传递给服务端内存使用；详见上文「Key 安全模型（BYOK）」。
- **预览隔离**：产物在 `sandbox` iframe 中渲染，与主应用隔离。
- **成本闸门**：仅对内置模型按「匿名身份 + 自然日 + 模型」分别计数（如 Flash 30 次/天、Pro 10 次/天），用户自配 Key 不占站长额度。
- **诚实报错**：未配置任何可用模型时返回明确的 503 并提示去「模型设置」配置，而不是渲染假页面冒充生成结果。

## 已知限制

- 产物固定为单文件 HTML，暂不支持多文件 React 工程生成。
- 本地 SQLite 为内存库 + 落盘快照，不支持多实例；线上使用 Supabase。
- jsdom 沙箱不是真浏览器内核，无法验证真实 CSS 渲染与视觉效果。
- 匿名身份存于 localStorage，换浏览器 / 清缓存会「换人」（限流与项目归属随之变化）。

## License

[MIT](LICENSE)
