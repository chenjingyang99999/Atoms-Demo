# Atoms Demo — 智能体驱动的「对话即应用」生成器

输入一句自然语言需求，一个多步骤智能体在浏览器里实时展示它的思考与工作过程（理解需求 → 制定计划 → 编写代码 → 产物自检），最终产出一份**自包含的单文件 HTML 应用**，可直接预览、继续改稿、一键分享。

> ROOT 笔试实战项目 · Next.js App Router + DeepSeek LLM · 前后端均跑在一个 Next.js 项目里

## 功能

- **一句话生成完整应用**：落地页 / 小工具 / 小游戏，产物是零依赖、双击即开的单文件 HTML（inline CSS/JS，无外部构建）。
- **Agent 过程可视化**：生成过程不是黑盒「转圈」，左侧时间线逐步点亮理解/计划/编码/自检四步，含 token 计数与耗时。
- **多轮改稿**：产物生成后继续对话（"把主题色改成暗黑"、"加一个 BMI 计算历史记录"），智能体增量修改现有代码。
- **预览错误自修复闭环**：预览 iframe 内注入运行时错误监控（`window.onerror` postMessage 上报），检测到报错自动调用 `/api/fix` 让 LLM 修复并重渲染，最多 2 轮。
- **分享链接**：每个应用可生成只读公开链接 `/share/[id]`，无需登录即可访问。
- **版本历史与回滚**：每次生成/改稿/修复都存版本快照，可一键回滚任意历史版本。
- **持久化**：SQLite（sql.js，WASM 实现零原生依赖，任何机器 `pnpm install` 即可跑）。存储层为 Repo 接口，可整体替换为 Supabase 而上层代码零改动。

## 安全与成本设计（核心取舍）

- **密钥只在服务端**：DeepSeek Key 存于服务端 `.env.local`，通过 `/api/generate` 服务端路由调用，**绝不出现在前端 bundle**（已验证构建产物）。
- **预览沙箱**：产物在 `sandbox` iframe 中渲染，与主应用隔离。
- **成本闸门**：匿名身份 + 自然日 30 次生成上限（`DAILY_LIMIT`），防止公开链接被刷爆。
- **诚实报错**：未配置 Key 时返回明确的 503 `NO_KEY` 提示，而不是渲染假页面冒充生成结果。

## 技术栈

- **框架**：Next.js 16 (App Router, Turbopack) + TypeScript + Tailwind CSS v4
- **LLM**：DeepSeek Chat（`deepseek-chat`），NDJSON 流式 Agent 步骤事件
- **持久化**：sql.js (SQLite WASM)，`data/atoms.db`
- **包管理**：pnpm

## 本地运行（三步）

```bash
pnpm install
cp .env.example .env.local   # 填入 DEEPSEEK_API_KEY=sk-...
pnpm dev
```

打开 http://localhost:3000，选一个模板卡片或直接输入需求即可。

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

支持 Vercel 等平台：环境变量配置 `DEEPSEEK_API_KEY`；只读文件系统下 SQLite 自动降级为内存态（功能可用、重启丢数据），切换 Supabase 只需实现 `lib/store.ts` 中相同的 `Repo` 接口。

## 已知限制

- 产物固定为单文件 HTML（题目要求范围），不支持 React 多文件工程。
- sql.js 为内存库 + 落盘快照，高频并发写入下不是生产级存储；生产建议切换 Supabase。
- 匿名身份存于 localStorage，换浏览器/清缓存会"换人"（限流与项目归属随之变化）。
