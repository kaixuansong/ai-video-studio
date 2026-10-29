# 编辑器浏览器验收

`editor-save.spec.ts`不是接口Mock测试：页面、Vite代理、Nest API、MySQL和资产文件读取都参与执行。
`editor-agent.spec.ts`是确定性Agent交互测试：模拟工程及提议/说明响应，真实解码本地MP4，验证两轮澄清/补充携带history、确认前不编辑、字幕执行、撤销和说明失败，以及原成片三轨裁剪；不调用真实模型或写数据库，不能用它证明模型语义选择正确。多轮用例同时输出agent-clarification.png及agent-subtitle.png。
已有单元/组件测试仍使用原Vitest入口，浏览器测试补充真实媒体与交互证据，不替代各层测试。

## 运行

`editor-asset-picker.spec.ts`（PR-072）3条，固定全局资产GET/项目GET与内存POST/PUT、真实横竖屏MP4/WAV。检查现有A（保留1～3秒/原声50%/字幕/音乐）追加B、项目外视频过滤/静态封面、实际12.06秒覆盖列表名义5秒、一次撤销/重做、原ID/范围/三轨保存重载；空工程首次加入也可撤销保存；文件404不提交不清历史。无需API/MySQL，不创建用户资产/工程或模型任务，输出asset-picker.png/library-restored.png。关闭/重新打开/切工程/离页晚回、容量与Space隔离由组件测试补充；不冒充真实数据库新持久化验收。最终联合回归见开发记录PR-072。

`create-layout.spec.ts`（PR-071）3条，仅固定GET响应和真实横竖屏MP4，验证1280/1440/1920比例、独立滚动后视频底部操作不被输入区遮挡、历史折叠不丢草稿、空态/图片校验、费用说明与首页默认大输入布局。运行此文件无需API/MySQL，不调用模型或写用户数据；输出create-landscape/portrait/empty.png。与conversation-completion.spec.ts联合共6条通过，后者继续覆盖原跨对话完成标记和查询错误。真实已保存对话另以只读GET检查截图，不把既有视频恢复算作界面成果。

`assets-page.spec.ts`（PR-070）3条，固定资产GET/真实横竖屏MP4，验证仅视频与计数、1280/1440/1920真实显示比例/无横向溢出、中文名称/元数据及播放、失败重试/仅音频空态和历史文件404不可用卡片。只运行该文件无需API/MySQL，不写用户库或调用模型；输出assets-responsive.png。另一次只读本地真实资产页检查得到20视频/18可读/2历史文件404，截图assets-real.png；它不是本测试固定数据，也不把文件丢失说成已恢复。

`editor-audio-scroll.spec.ts`（PR-069）共3条，真实MP4/120秒WAV、固定工程GET及内存PUT。检查放大后的音频主体移动/左裁剪/右裁剪边缘自动横滚，鼠标位移加实际滚动差的草稿范围、垂直移出停滚、未松手无保存、Esc取消可重新拖动、一次撤销/重做及保存重载。运行`pnpm test:e2e editor-audio-scroll.spec.ts`无需API/MySQL，不写用户数据或调用模型；输出audio-scroll-move/start/end.png。零/负首帧时间差、速度、滚动端点、邻居限位与多种取消清理由独立手势测试验证，不宣称其他轨道已支持自动滚动。

`editor-context-menu.spec.ts`（PR-068）真实MP4/WAV、固定项目GET与内存PUT，验证Space从播放头播放/暂停、项目名称输入空格不播放、右键选择正确视频/字幕/音频并分派分割/删除/一次撤销、空白菜单无误删、菜单收回窗口、Esc/外点关闭以及其他区域不拦默认菜单。运行`pnpm test:e2e editor-context-menu.spec.ts`无需API/MySQL，不调用模型或写用户数据库，输出timeline-context-menu.png。长按/修饰键/输入法、卸载、更多关闭情形由组件测试覆盖；不新增其他快捷键。

`conversation-completion.spec.ts`（PR-067，替换已移除的task-center用例）共3条，真实MP4、固定对话/任务GET，无模型或用户数据库写入。检查切到B或去编辑器后A完成只给A历史行标记“已完成”，点击A清除并播放实际结果；查询502在原消息重新查询，真实failed不标完成。断言没有视频任务入口/全局弹窗/抽屉，每例任务恰好2次GET，未放行生成/取消/模型POST。图为conversation-complete.png，运行`pnpm test:e2e conversation-completion.spec.ts`无需API/MySQL。Store竞态、读取失败不误清、重复注册、取消/删除由单元/组件测试覆盖；仅会话内标记，不证明刷新未读恢复、SSE/回调、关页通知或数据库E2E。

`editor-autosave.spec.ts`（PR-065）共3条，真实本地MP4、内存工程GET/PUT，验证已有项目内容稳定后自动保存：慢A期间改B/C不并发，只补存C并带新version；保存不占历史，撤销后继续自动保存、重载恢复；503暂停、继续编辑不重试、手动成功恢复；409保持旧version和本地修改，不擅自覆盖远端。运行`pnpm test:e2e editor-autosave.spec.ts`无需API/MySQL，不写用户数据库或调用模型。输出autosave-restored.png/autosave-paused.png，后续测试会替换结果目录。新工程首次手动、拖拽草稿、取消、切项目与卸载由组件可控时钟另测，不把固定响应当真实持久化E2E。

`editor-combined.spec.ts`（PR-064）共3条，固定模型/工程GET/内存PUT，真实MP4/WAV：正常组合、结果说明失败、名义保留8秒但实际只有2秒而字幕在3～4秒的整组拒绝。验证两步卡片、确认前不改、一次提交/版本/撤销/重做、跨素材元数据不清回执、真实新字幕ID和保存重载，静音0与音乐范围保留；失败不写内容/历史或发送结果。单独运行`pnpm test:e2e editor-combined.spec.ts`，无需API/MySQL，无真实模型或用户数据库写入，不代替语义/持久化E2E。保存combined-proposal.png，后续运行会替换结果目录。

`editor-volume.spec.ts`（PR-063）固定工程GET/内存PUT，真实MP4/WAV，验证同源三片段原声独立100/50/0、旧工程默认值、原素材预览隔离、分割继承、一次历史/保存重载、同源自动切点的video.volume及实际AAC重解码幅度，静音段仍有背景音乐。保存只修改测试内存，无用户数据库写入或付费调用；不是本轮真实持久化E2E。输出video-original-volume.png及声音测量附件，截图已检查。单独执行`pnpm test:e2e editor-volume.spec.ts`即可，无需API/MySQL；schema与BFF字段保留另有单元测试。

`webav-export.spec.ts`是独立开发实验的真实适配验证，不使用用户工程或API。直接在apps/web执行`pnpm test:e2e webav-export.spec.ts`即可，无需API/MySQL。共2条：仓库视频/测试WAV验证准备和合成取消、双轨下载、同源秒数直接比图（不搜索邻帧）、字幕/黑尾/原声，以及滑块50%/100%/静音的实际AAC、多次clone/split后PCM不变；另一条在浏览器用库生成零/0.4秒起点/90度旋转/无原声MP4，作为真实本地输入，验证同源时间和前置空白。产物为`webav-three-tracks.mp4/png`及测量附件。Mediabunny读取、公开IClip衔接WebAV合成，没有MP4字节补丁/模型/上传/保存。**仍只证明当前短样本，不是正式迁移、全格式兼容或帧级同步验收**；末尾量化和生命周期限制见docs/webav-export-lab.md最新段。

`editor-export.spec.ts`现有6条正式三轨输出回归，替代旧无声测试；固定工程GET与真实MP4/WAV，不要求API/MySQL。主用例覆盖准备/输出取消、avc/aac双轨下载/重解析、相同源时间画面、重叠白红字幕位置与颜色、黑尾青色字幕/消失、音乐空白RMS0/25%尾部频率幅度及原声；其余验证完整6.08秒原文件、纯音乐和纯字幕。PR-061增加真实300秒8kHzWAV（约4.8MB）选240～242.8秒并放0.2秒，检查约3秒输出及重解码空白/频率/50%音量，不只修改工程duration；PR-062增加末尾精度用例。PR-063最终5条Agent/6条成片输出/1条原声，共12条默认Edge联合通过；不是重跑真实数据库保存用例。工程保存状态/撤销不变，无用户数据库写入/上传/模型。单独执行`pnpm test:e2e editor-export.spec.ts`，产物`project.mp4`、`project-subtitles.png`、`video-export.png`及测量附件保留在本次test-results。不是所有设备/格式或逐帧同步验收；后续运行会替换结果目录。

1. 启动本地MySQL及API：在仓库根目录执行 `pnpm dev:api`。
2. 确保已安装桌面Edge。测试使用本机Edge，不自动下载浏览器。
3. 在 `apps/web` 执行：

```powershell
pnpm test:e2e
```

测试会复用5173端口的Vite；未启动时自动启动，API仍需要手动启动。
地址固定为本机localhost，不连接线上环境。测试不调用任何付费模型，也不创建视频生成任务。

如果只检查Agent字幕/成片裁剪交互、不创建任何测试资产或工程，可在apps/web执行：

```powershell
pnpm test:e2e editor-agent.spec.ts
```

这组共5条：字幕说明成功/失败各一条，成片1～9秒跨片段截取、6～9秒删去当前素材后切源、12～15秒仅保留音频各一条。
使用真实本地MP4/WAV和浏览器事件，检查确认前不修改、三轨一次撤销/重做、结果回执、说明失败不回滚；1～9秒还验证修改后跨源播放。
项目GET/PUT与模型响应在这组中为固定测试数据，刷新恢复只证明前端保存消费，不代替下面的真实数据库用例，也不证明真实模型一定选择正确工具。
PR-055修复封面/解码资源后，这组已移除关闭硬件视频解码的test.use参数，使用默认Edge配置；失败时记录媒体节点和错误，不自动重跑。

## editor-media.spec.ts：现有工程的只读绿屏验收

设置EDITOR_MEDIA_PROJECT_ID为一份包含两段猫狗视频的现有工程ID，再执行以下命令（apps/web目录）：

```powershell
$env:EDITOR_MEDIA_PROJECT_ID = '现有工程ID'
pnpm test:e2e editor-media.spec.ts
```

不设置变量时该条跳过，避免将个人工程ID硬编码进测试。需要本地API/文件服务，测试只放行projects/assets的GET，禁止保存、上传与模型调用。
默认Edge配置下4次页面加载、16次素材选择播放，检查两张静态封面、已知猫狗画面不是纯绿/黑、切换后旧src释放、灰色播放头及返回、工程始终已保存。
像素断言针对已知非纯色测试媒体，不是生产绿帧识别器。不会写入用户工程；成功保存real-assets.png。
与5条Agent用例一起运行时共6条，PR-055已通过。它们证明当前样本的页面资源修复，不保证任意驱动/视频格式，也不是性能实测。

PR-062新增整数微秒末尾用例，editor-export.spec.ts现共6条。默认使用仓库真实MP4，构造亚微秒末尾表示差异，调用正式exportProject完成合成/重新解析，再验证超过源末尾一个整数微秒会拒绝。可设置EDITOR_EXPORT_ASSET_ID指定现有素材ID，改用GET实际文件并将其时长四舍五入6位小数；只消费测试临时快照，不读取/修改用户工程，不上传或调用模型。2026-10-29默认Edge6条通过，指定截图5.041666666666667秒素材后单独复跑该条也通过。生产容量/帧量化边界不因此放宽。

## editor-save.spec.ts验证什么

- 从空编辑器真实上传仓库已有的横屏和竖屏MP4，以独立名称存为测试资产。
- 裁剪视频；导入现场生成的12秒WAV，分割成三段、删除中段留空、独立调音量。
- 添加字幕、改样式、真实Pointer拖动，检查一次操作对应一次撤销和重做。
- 预览跨越音乐空白、视频切点和视频末尾，检查音频节点的播放状态与音量。
- 真实POST保存，再PUT更新，检查version递增，独立GET取回相同工程内容。
- 关闭原页面，在新的浏览器上下文打开工程，逐项核对三轨及未保存状态。

该真实保存用例不通过 `route.fulfill` 伪造项目/上传响应；路由只放行真实业务接口，阻断意外模型或任务请求。
检查播放节点状态不等于人工听音、帧级同步或硬件时钟误差测量。该用例也不覆盖Agent语义、断网、并发保存冲突及所有格式。

## 数据与产物

每次运行完整测试集或editor-save.spec.ts，会真实创建两份视频资产、一份音频资产和一个名为 `E2E 三轨保存恢复 时间戳` 的新工程，
不会修改既有工程。失败时可能只留下部分上传资产。当前没有删除接口，不为测试扩建后端，数据保留供人工复查。
因此不要循环压力运行；后续进入CI时应另配隔离测试数据库和存储。

成功后终端输出测试工程URL，工程JSON和恢复截图位于 `test-results/`。失败时保留截图、页面快照和trace，目录不提交Git。
Playwright每次运行会替换这个结果目录；需要长期保留的验收截图/JSON请另存，不影响数据库中的测试工程。

```powershell
pnpm exec playwright show-trace "test-results/失败用例目录/trace.zip"
```

工程内容应跨页面恢复；撤销历史仍仅属于当前会话，重新打开后撤销按钮禁用，这是当前产品边界。
