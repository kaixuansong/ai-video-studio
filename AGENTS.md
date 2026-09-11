# Agent驱动的AI视频创作工作台：项目协作约定

> 最后更新：2026-09-04  
> 适用目录：`D:\AIStudio\ai-video-studio`  
> 用途：记录用户与 Codex 已确认的项目约定。处理本项目的任何问题前，应先完整阅读本文件，再按需读取架构文档和每日计划。

## 1. 沟通与学习方式

- 用户当前处于前端项目学习阶段，按照新手能够理解和验证的节奏协作。
- 每次只推进一个小步骤；不要一次布置大量目录、文件、依赖或概念。
- 要求用户创建文件或目录前，先解释：它负责什么、为什么需要、为什么放在这里、完成后如何验证。
- 不假设用户已经理解 Monorepo、路由、状态管理、工程化或媒体 API 等概念。
- 优先使用直白中文，必要术语第一次出现时解释。
- 用户明确要求前，不直接生成或修改项目代码；只读检查、解释和文档同步可以进行。
- 如果用户正在手动开发，先检查当前磁盘状态，避免依据过期结构给出建议。
- 不通过创建大量空文件或空目录制造进度；目录随真实代码和业务逐步出现。
- 给出命令时说明应在哪个目录执行，以及执行后预期看到什么。
- 发现用户方案存在问题时给出具体原因，不机械顺从，也不无故扩大技术范围。
- 当前学习与实现顺序采用 UI-first：先用静态页面和页面内 Mock 数据做出可见结果，再补交互；只在页面出现真实数据需求后定义 TypeScript/Zod、API、DTO 和数据库模型。
- 当前学习阶段不主动加入 `aria-*`、`role`、`sr-only` 等专门的无障碍辅助代码，优先保持模板直观；保留 `main`、`nav`、`button` 等有助于理解结构的原生标签，以及中文输入法处理等实际交互逻辑。
- 不提前定义宽泛的通用领域模型。前端 Schema 应对应明确的接口用途，例如 `ProjectSummary` 或 `ProjectEditorSnapshot`，而不是脱离页面的通用 `Project`。
- lint-staged、GitHub Actions、根目录统一检查脚本和完整构建检查暂缓，待第一批业务页面形成后统一补齐；日常开发仍保留必要的局部运行验证。

## 2. 项目名称与目录

- 简历/产品名称：`Agent驱动的AI视频创作工作台`。
- 工程与仓库名称：`ai-video-studio`。
- 项目目录：`D:\AIStudio\ai-video-studio`。
- Web 包名：`@ai-video-studio/web`。
- API 包名：`@ai-video-studio/api`。
- 不再使用 `GiliMotion Studio`、`GiliMotion` 或 `gili-motion-studio` 旧名称。

## 3. 基准文档

以下文件是项目的长期基准：

1. `D:\AIStudio\AI视频创作工作台-大厂前端求职版项目设计与技术架构文档.md`
2. `D:\AIStudio\AI视频创作工作台-9周45工作日每日开发计划-纯多模态视频版.md`

Day 1 补充文档位于：

- `docs/product-scope.md`
- `docs/demo-story.md`
- `docs/wireframes.md`
- `docs/risks-and-cuts.md`
- `docs/decisions/001-project-baseline.md`
- `docs/decisions/002-ui-first-development.md`

需求改变且影响范围、技术栈、页面或排期时，应同步更新对应文档，不能只在对话中口头改变。

## 4. 求职与产品定位

- 项目用于应聘大厂前端开发、AI产品前端和复杂Web工作台岗位。
- 简历重点必须是Vue、TypeScript、复杂交互、浏览器API、状态设计、可靠性、测试和性能优化。
- NestJS只作为保障前端业务闭环的轻量BFF，不把项目包装成后端项目。
- 产品主线：多模态视频生成 + 可控Agent + 视频/音频/字幕轻量时间线 + 灵感广场。
- 参考即梦的生成、Agent和灵感入口，参考剪映的素材/预览/属性/时间线布局，但不复制品牌视觉或完整专业能力。
- 产品主视觉采用浅灰页面背景、白色面板、深色文字和青蓝强调色；媒体预览区域可局部使用深色背景，但不把全站做成深色主题。
- 首页、灵感广场和创建入口采用单一固定窄侧栏，不设置全局顶部导航；用户头像位于侧栏底部。编辑器后续使用独立的项目级工具栏。
- 统一生成页在全局窄侧栏与主要创作区之间设置可收起的创作历史栏，用于新建对话、切换最近创作记录；一期先用页面内 Mock 数据验证交互。
- 首页使用统一创作输入框，左下角下拉选择“Agent 模式”或“视频生成”，默认 Agent 模式；共用提交按钮，切换保留输入，不再在输入框下方单列直接生成按钮。
- 一期只交付桌面Web，按1440×900设计，验证1280～1920px；低于1200px提示使用桌面浏览器。

## 5. 当前技术栈

### 前端保留

- Vue 3
- TypeScript
- Vite
- Vue Router
- Pinia
- Zod
- Element Plus
- 原生 Fetch API + AbortController
- 原生 HTML/CSS + CSS Variables
- Pointer Events、requestAnimationFrame、Observer、Worker、媒体API等原生Web能力
- Vitest、Vue Test Utils、MSW、Playwright、ESLint/Oxlint、Prettier和GitHub Actions

### Element Plus使用边界

- 用于表单、弹窗、选择器、分页、消息提示等标准业务控件。
- 首页、灵感广场卡片、Agent计划与ToolCall、播放器、时间线及其复杂交互保持自定义实现。
- 不允许整个项目呈现为默认后台管理模板。

### 当前不使用

- TanStack Query
- VueUse
- Sass/SCSS
- `packages/contracts`共享契约包
- Redis/BullMQ、Kafka、微服务、Kubernetes
- LangChain、LangGraph、RAG、向量数据库（一期）

服务端状态使用业务Composable和有明确边界的轻量QueryCache，只实现请求取消、去重、短期缓存、分页、失效和乐观回滚，不复刻完整TanStack Query。

## 6. Monorepo与接口边界

pnpm workspace只包含：

```text
apps/web
apps/api
```

- 只保留根 `pnpm-lock.yaml`。
- Vue在 `apps/web/src/shared/api` 内维护实际消费的前端类型与Zod Schema。
- NestJS在 `apps/api` 内维护DTO、错误结构和SSE输出。
- 不把Prisma数据库类型直接暴露给前端。
- 接口规模明显增长后再评估OpenAPI类型生成。

## 7. 页面与路由增量策略

当前建立五个懒加载占位路由：

```text
/ 
/create
/assets
/projects/:projectId/editor
/explore
```

- `/create` 是统一生成页，创作草稿用 `mode` 区分 Agent 模式和直接视频生成；两种模式都允许上传可选参考图片，没有图片时使用纯文本，有图片时文本和图片共同作为输入。Agent 不设置独立侧栏入口或独立 `/agent-create` 路由。

- `/login`、`/projects` 在第2周业务开始时创建。
- `/works/:workId`、`/profile` 在第7周创建。
- `/assets` 作为侧栏可访问的全局资产库；编辑器左侧素材面板只展示和管理当前项目使用的资产。
- 任务一期放在全局任务抽屉，不预设 `/tasks`。
- 只有需要独立访问、刷新后停留、分享URL、资源ID、独立权限或明显不同布局时，功能才升级为路由页面。
- Dialog、属性面板、版本选择和付费审批保持为组件。

## 8. 目录创建策略

当前阶段只需要理解并逐步建立：

```text
src/views
src/router
src/shared/styles
```

- `views`：与URL对应的完整页面；这是用户确认采用的目录名，不再改回 `pages`。
- `router`：建立URL与页面组件之间的映射。
- `shared/styles`：全局样式和CSS Variables设计Token。

以下目录在出现真实业务代码时再创建，不提前铺空目录：

```text
app
widgets
features
entities
shared/api
shared/media
shared/workers
```

## 9. 模型与成本策略

- Mock-first：开发、测试和CI默认使用MockVideoProvider与MockMusicProvider。
- CI永远不调用真实模型。
- 真实视频和音乐Provider只做计划规定的少量人工验证，结果保存后复用。
- 付费视频或音乐调用必须由用户审批。
- 音乐失败时可降级为用户上传或本地授权素材。
- 不承诺未经核验的模型价格、公开API或商用授权。

## 10. 一期明确不做

- BVH、科研动作模型、Three.js和专业3D编辑
- 独立AI图片生成和AI图片画布
- 专业调色、绿幕、复杂关键帧、多机位和专业混音
- 歌词、人声歌曲、自动卡点和音频分轨
- 原生移动端、移动Web编辑器和小程序
- 完整复刻即梦或剪映
- 为简历堆砌没有代码、测试或测量证据的技术

## 11. 修改与检查原则

- 用户的现有修改属于用户，未经明确要求不覆盖。
- 修改前先读取相关文件和当前结构。
- 诊断或检查请求默认只读，不自动修复。
- 用户明确要求实现时，才修改代码，并按风险进行typecheck、lint、test或build验证。
- 不使用破坏性Git或文件命令。
- 发现文档与实际项目不一致时，指出差异并询问/判断应以用户最新明确要求为准。
- 每次交付说明：修改了什么、没有修改什么、用户下一步只需要做什么。
