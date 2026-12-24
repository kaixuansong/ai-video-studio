# AI 视频生成与剪辑工作台

全栈 AI 视频生成与轻量剪辑桌面 Web 工作台，面向个人短视频素材创作与二次编辑场景。支持流式多轮创作对话、文字 / 参考图生成视频、自然语言剪辑、视频 / 音频 / 字幕三轨时间线编辑、浏览器侧 Canvas 合成预览与短工程 MP4 导出。

## 整体架构

```mermaid
flowchart LR
  U["桌面端 Vue 3 工作台"] -->|POST 创建轮次| API["NestJS 后端服务"]
  U -->|GET SSE 增量订阅 + Last-Event-ID| API
  API --> DB[("MySQL / Prisma")]
  API --> RD[("Redis Stream 短期事件缓存")]
  API -->|Tool Calling / 理解 / 生图 / 生视频| LLM["大模型与多模态服务"]
  U -->|三轨时间线 / Pointer Events| ED["剪辑工作台"]
  ED -->|Mediabunny + WebAV| CV["Canvas 实时预览 & MP4 导出"]
```

## 核心功能

### 1. AI 创作与流式传输
- **原生 Tool Calling 决策循环**：模型结合多轮需求与工具执行结果，动态调用素材理解、参考图生成 / 修改、素材检索与视频生成工具推进多轮创作；参考图生成后等待用户确认采用，单轮受有限调用次数与预算约束，避免无界自动重试。
- **SSE 增量输出与断线恢复**：将“创建任务（`POST`）”与“订阅进度（只读 `GET`）”解耦，前端基于 `Fetch + ReadableStream` 与服务端短期事件缓存封装流式链路，通过 `Last-Event-ID`、指数退避重连与事件去重恢复中断输出，避免内容丢失或重复触发付费生成。
- **跨页任务同步**：通过 Pinia 全局 Store 跟踪异步视频生成与创作运行状态，支持切页后的状态同步与完成提醒。

### 2. 三轨剪辑工作台与自然语言剪辑
- **三轨直接操控**：基于 Pointer Events 实现视频、音频、字幕三轨拖动、裁剪、分割、删除、吸附与画面内字幕拖拽，建立「素材时间 — 成片时间 — 像素坐标」映射，保证多片段拼接后时间线位置与预览画面准确对应。
- **草稿态与持久化一致性**：分离拖动临时草稿与正式工程状态，交互结束后一次提交；支持快照级撤销 / 重做、防抖串行自动保存与多标签页版本冲突（`409`）拦截。
- **自然语言剪辑**：由模型将自然语言指令转为结构化剪辑方案（选段裁剪、成片裁剪、按画面生成字幕、片段生成与追加），确认后复用手动剪辑入口更新工程，通过编辑版本校验防止旧 AI 方案覆盖用户后续修改。
- **Canvas 预览与短工程导出**：针对原生 `<video>` 跨素材切源黑屏与卡顿，采用 `Mediabunny + WebAV` 重构 Canvas 预览链路，结合相邻片段预加载与缓存复用改善播放衔接；支持浏览器侧短工程（≤30s、≤10 视频段）三轨 MP4 导出。

### 3. 渲染与性能优化（本地实测）

| 优化项 | 核心方案 | 本地实测结果 |
| --- | --- | --- |
| 流式输出高频渲染 | 缓冲队列 + `requestAnimationFrame` 按帧合并刷新 | 真实模型流采样回放中，文本组件更新频率峰值从 **100 次/秒降至 28 次/秒** |
| 长对话列表开销 | 集成 `vue-virtual-scroller` 动态高度虚拟滚动（≥20 轮启用）+ 离屏卸载 | 100 轮图文与视频混合对话下，整页 DOM 节点从 **4136 降至 231**（滚动峰值 348），挂载 `<video>` 从 40 个降至 0～2 个 |
| 时间线缩略图加载 | 有界并发调度 + 同素材批量取帧 + 缩略图 LRU 缓存复用 | 本地六片段工程缩略图就绪耗时从 **6.19s 缩短至 2.50s**（单片段工程 LCP 1.40s → 0.90s） |

> 以上数据均在本地单机生产构建 + Chrome / Edge 环境下通过自动化脚本多次对照测得，用于验证优化前后的相对收益，不代表公网线上监控指标。

### 4. 账号鉴权与额度保护
- 支持 HttpOnly Cookie（及 Bearer）JWT 认证、账号级数据归属隔离、登录 / 注册按 IP 限流、单用户与全站模型调用额度原子扣减。

## 技术栈

- **前端**：Vue 3、TypeScript、Pinia、Vue Router、Vite、Zod、Element Plus、WebAV、Mediabunny、`vue-virtual-scroller`
- **后端**：NestJS、TypeScript、Prisma、MySQL、Redis（短期流式事件缓存）
- **工程与测试**：pnpm Workspace、Vitest、Playwright、oxlint / ESLint

## 目录结构

```text
apps/
  web/                # Vue 3 前端应用（首页、登录、AI 创作、资产库、三轨剪辑工作台）
  api/                # NestJS 后端服务（鉴权、对话与 Agent、视频/图片任务、资产、工程）
deploy/
  nginx.conf.example  # 生产环境同域反代配置示例（SPA + API + SSE + 大文件上传）
compose.redis.yml     # 本地 Redis 启动配置
```

## 环境要求

- Node.js `^22.18.0 || >=24.12.0`
- pnpm `^11`
- MySQL 8+
- Redis 7+（用于 SSE 短期流式事件恢复）
- 桌面端现代浏览器（推荐 Chrome / Edge 最新稳定版，支持 WebCodecs）

## 本地开发

1. **安装依赖**

```bash
pnpm install
```

2. **启动 Redis（可选 Docker）**

```bash
docker compose -f compose.redis.yml up -d
```

3. **配置后端环境变量**

复制 [apps/api/.env.example](apps/api/.env.example) 为 `apps/api/.env`，按需填写 `DATABASE_URL`、`REDIS_URL`、模型 API 密钥（`ARK_API_KEY`、`ARK_AGENT_MODEL`、`ARK_VIDEO_MODEL`、`ARK_IMAGE_MODEL`、`ARK_VIDEO_UNDERSTANDING_MODEL`）及 `AUTH_JWT_SECRET`。

4. **初始化数据库与管理员账号**

```bash
cd apps/api
pnpm exec prisma generate
pnpm exec prisma migrate deploy
pnpm build
node scripts/setup-admin.mjs
```

> 首次执行 `setup-admin.mjs` 会为 `studio-admin` 生成随机密码并写入 `apps/api/.local-admin.json`（已加入 `.gitignore`）。

5. **启动前后端开发服务**

```bash
# 终端 1：启动后端（默认 http://localhost:3000）
pnpm dev:api

# 终端 2：启动前端（默认 http://localhost:5173，/api 代理至后端）
pnpm dev:web
```

## 生产部署指南

1. **准备生产环境配置（`apps/api/.env`）**
   - `NODE_ENV=production`
   - `PORT=3000`
   - `TRUST_PROXY=1`（位于单层 Nginx 反代之后时启用，确保限流读取真实客户端 IP）
   - `AUTH_JWT_SECRET=<至少 32 字节强随机字符串>`
   - `PUBLIC_ORIGIN=https://your-domain.example`（生产 Cookie 强制 `Secure`，需启用 HTTPS）
   - `ALLOW_REGISTRATION=false`（生产默认关闭自主注册；登录页会自动隐藏注册入口）
   - 正确配置 `DATABASE_URL`、`REDIS_URL` 与模型密钥。

2. **执行迁移、编译与初始化管理员**

```bash
pnpm install --frozen-lockfile
cd apps/api
pnpm exec prisma generate
pnpm exec prisma migrate deploy
cd ../..
pnpm build
cd apps/api
node scripts/setup-admin.mjs
```

> 初始化完成后请将 `apps/api/.local-admin.json` 中的管理员密码移入密码管理器并删除服务器上的该明文文件。

关闭自主注册时，可通过管理员脚本手动创建体验账号并分配额度（默认每个账号 1 次视频、1 次图片、20 次文本 / 理解额度）：

```bash
cd apps/api
node scripts/create-user.mjs demo01              # 自动生成随机密码
node scripts/create-user.mjs demo02 Pass123456   # 指定密码（可选 --video=1 --image=1 --model=20）
```

3. **启动后端服务（建议配合 systemd / PM2）**

```bash
cd apps/api
pnpm start:prod
```

健康检查接口：`GET http://127.0.0.1:3000/health`（返回 `{"status":"ok"}`）。

4. **配置 Nginx 托管前端与反代 API**
   - 将 `apps/web/dist` 部署到静态目录。
   - 参考 [deploy/nginx.conf.example](deploy/nginx.conf.example) 配置 HTTPS、SPA `try_files`、`/api/` 转发、`proxy_buffering off`（保障 SSE 流式输出）以及 `client_max_body_size 110m`（保障视频上传）。

## 常用校验命令

```bash
pnpm typecheck     # 前后端 TypeScript / vue-tsc 类型检查
pnpm build         # 前后端生产构建
pnpm --filter @ai-video-studio/api test
pnpm --filter @ai-video-studio/web test:unit -- --run
```

## 已知边界

- 仅面向桌面端现代 Web 浏览器（建议宽度 ≥1280px），不提供移动端适配。
- 浏览器侧成片导出限定为短工程（≤30 秒、≤10 个视频片段，源 MP4 ≤60 秒 / 100MB）。
- 生产上线前建议在运维层额外补齐数据库与 `apps/api/storage` 备份、磁盘上传空间监控、Redis 鉴权与模型厂商侧消费限额。
