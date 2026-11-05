# 编辑器浏览器验收

## 当前唯一WebAV预览回归（PR-115）

PR-117：`check-project-preview.mjs --handoff`只验预览交接。固定亮MP4的0.5秒交替片段、第三文件400ms延迟、裁剪重建/选择片段；采样显示画面的中心像素与准备提示，结束检查旧静态图隐藏且清成1×1。像素判断仅适用于该已知测试素材，不进入生产；刻意排除真实黑尾，不能把暗画面当解码失败。加`--diagnose`只输出观察、不执行无黑帧断言，便于复现；所有API仍拦截，无用户数据或模型写入。

PR-116提供轻量界面检查：运行`check-project-preview.mjs --layout`，可用`PREVIEW_LAB_URL`指定已启动的Vite。检查1280×800、1440×900、1920×1080的等比画面/控制区边界/无横向溢出，并验证播放、Space、时间线分隔条、竖屏素材和区间返回；截图在同一忽略缓存目录。此入口只拦截只读工程/素材，不调用模型或写用户数据，无需跑整条导出回归。

`editor-preview.spec.ts`复用`check-project-preview.mjs --editor`。也可先开本地Vite，设置`PREVIEW_LAB_URL`后直接用Node执行该脚本；所有API在浏览器内拦截，上传/PUT只回显内存，使用本地MP4/WAV，不需要API/MySQL或收费模型。覆盖播放/Space/Pointer定位、字幕像素草稿与取消、扩展裁剪、区间自然结束、固定Agent应用撤销、音频分割删除历史、内存保存刷新、实际短工程三轨MP4、20段/300秒音乐和片尾重播、503重试、空页导入/音量/删空撤销及退出释放。截图在忽略目录`node_modules/.cache/webav-preview-check/`。

直接执行无`--editor`参数检查DEV工程实验页。旧8份原生专项在`native-preview-reference/*.archive`保留作业务清单，尚非逐项迁移，不应当作当前已通过覆盖；下方相关旧条目是历史。PR-118已将`editor-performance.spec.ts`适配正式WebAV，旧原生数字保留作历史，不直接计算两代引擎提速比例。

## 独立生产性能基线

`editor-performance.spec.ts`不参与默认E2E清单，单独使用`playwright.performance.config.ts`和5175端口的生产预览。在apps/web执行`pnpm perf:build`，再执行`pnpm perf:preview`并保持该终端打开；另一个终端同目录执行`pnpm test:perf`。完成后在预览终端Ctrl+C退出。生产预览明确独立管理，避免本机Windows运行器托管Vite时测试完成后等待子进程退出。如本机pnpm版本切换受限，可直接用已安装运行时，前两条同一终端、最后一条在另一终端：

```powershell
& 'D:\tools\node\node.exe' node_modules/vite/bin/vite.js build --outDir node_modules/.cache/editor-performance-dist
& 'D:\tools\node\node.exe' node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 5175 --strictPort --outDir node_modules/.cache/editor-performance-dist
& 'D:\tools\node\node.exe' node_modules/@playwright/test/cli.js test --config playwright.performance.config.ts
```

不要求API/MySQL，固定2个真实本地MP4、20视频片段、20字幕、10音频片段。WAV在测试内存生成，所有API由测试拦截，PUT仅更新临时内存工程，其他请求全部中止，不上传/写用户数据或调用模型。使用默认Edge解码设置、1440×900，不主动设置CPU/网络降速，浏览器无头运行。

PR-118协议：等WebAV播放可用/旧图遮罩隐藏/120个缩略图节点，先自然播放观察至少4个跨源切点，再3轮左裁剪/撤销/时间线定位/字幕移动/音频移动。普通拖动30px、时间线20%→80%，均30步/每步16ms。松手至新画面绘制＋按钮可用＋撤除旧图，用RAF观察，不再只等松手后两次RAF。固定素材按横竖尺寸识别来源，按主画布全背景填充周期只记最后的视频绘制，排除字幕和重复帧；不是任意素材通用测量器。之后保存到内存→SPA返回创作页→等1秒/强制GC→采集资源，再通过链接重进。第一交互轮记`interaction-trace.json`，自然播放不启用Trace。`webav-runtime-baseline.json`保存切点/手势原始记录、环境与资源观察，忽略目录重跑覆盖；原`runtime-baseline.json`是旧时代文件名。结果和测量校准见docs/editor-runtime-performance-baseline.md当前节。

边界：RAF间隔不是输入延迟/INP；DOM MutationObserver计数不是Vue组件渲染次数；Long Tasks按发生时间归属并排除上一手势延迟回执；CDP JS堆及WeakRef观测VideoDecoder不覆盖GPU/驱动/音频解码总内存。3轮样本不能证明没有泄漏，也没有跨机器对比意义。第一轮Tracing及自动化注入会带来开销，接口和网络是本地替身，不能将数据写成生产用户P95。没有性能阈值断言，正确性仅断言无越界API/页面错误、离页媒体节点清除和无仍存活的非closed VideoDecoder。详细结果与失败记录见docs/editor-runtime-performance-baseline.md。


`editor-save.spec.ts`不是接口Mock测试：页面、Vite代理、Nest API、MySQL和资产文件读取都参与执行。
`editor-agent.spec.ts`是确定性Agent交互测试：模拟工程及提议/说明响应，真实解码本地MP4，验证两轮澄清/补充携带history、确认前不编辑、字幕执行、撤销和说明失败，以及原成片三轨裁剪；不调用真实模型或写数据库，不能用它证明模型语义选择正确。多轮用例同时输出agent-clarification.png及agent-subtitle.png。
已有单元/组件测试仍使用原Vitest入口，浏览器测试补充真实媒体与交互证据，不替代各层测试。

## 运行

PR-078：`video-reference.spec.ts`新增1条，固定API/内存保存与真实PNG/MP4。检查来源旧A非最新B、继承图/比例/保留反馈/取消、点击零POST、先方案不生成、确认后新旧视频并存、刷新零POST，以及用户明确删除来源后已保存引用快照仍可恢复。与creation-first-frame/creation-stream/reference-image/reference-selection联合9条通过；截图video-reference-selected.png。BFF同对话成功任务过滤、可信快照和禁止旧目标授权由API测试覆盖；不调用模型、不新增用户数据库内容，不把内存保存当作新真实数据库或画面语义验收。

PR-077：`reference-selection.spec.ts`新增1条固定接口/内存保存＋真实PNG解码专项，覆盖最新B时选择旧A、文字/比例/焦点保留、选图零POST、移除不回B、本地File替换后再选A不上传、保存失败保留/手动重试、保存后刷新、切对话清未发送选择。原卡片冻结确认及后端实际首帧参数由单元/组件补充。与creation-first-frame/creation-stream/reference-image联合8条通过，截图reference-selected-a.png；不调用模型、不写用户数据库，不冒充新真实持久化/生成效果验收。

PR-076：`creation-stream.spec.ts`新增3条，不需要API/MySQL。测试启动本地HTTP服务，在浏览器断言首段已渲染后才发下一段和done，而不是route.fulfill一次返回整包；覆盖参考图/视频方案、断流保留草稿、正式结果前无生成入口及结束后光标消失。API原生工具参数的部分解析由对应API测试覆盖，浏览器不冒充真实Provider分块/性能验收。与reference-image3条联合6条通过；截图stream-prepare_image/prepare_video/interrupted.png。无真实模型/用户数据库写入。

PR-075补充：reference-image.spec.ts现为3条。新增固定404详细错误，验证错误码/原因/请求标识按行展示、没有重新生图或视频按钮、刷新仅GET；不调用真实Provider、不改用户数据库，截图reference-image-error.png。原两阶段图片/视频专项保留。

`reference-image.spec.ts`（PR-074）2条真实PNG/MP4＋固定接口，不需要API/MySQL也不调用付费模型：准备方案不生图、点击才POST一张、图片成功不自动视频、刷新零POST、处理中GET恢复、再明确确认视频且仅一次。与creation-first-frame/create-layout/conversation-completion联合9条通过；输出reference-image-fresh.png/reference-image-processing.png。真实Seedream权限、画面效果和费用仍待用户单独验收。

`creation-first-frame.spec.ts`（PR-073）为真实PNG＋固定接口专项：multipart携带图片、两轮沿用、刷新零POST、换图、移除、上传失败恢复原文与File；不要求API/MySQL，不调用模型或保存用户资产。Provider的image_url/first_frame以及旧图片授权由API单测验证，不能据此声称真实图生视频效果已验收。与create-layout和conversation-completion联合回归，截图为first-frame-restored.png。create-layout的无效图片用例现在要求明确移除错误图片后才允许纯文本提交。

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

## WebAV独立预览手动诊断（不进默认E2E/CI）

PR-114：编辑器现在自动使用唯一WebAV，不再点击试用或切回原生。当前默认`editor-preview.spec.ts`复用`check-project-preview.mjs --editor`真实MP4/WAV内存流程，覆盖三轨/历史/保存快照/区间与固定Agent建议/超限可编辑/离页释放，不写用户数据库或调用模型。8份旧原生事件/节点专项已保存在native-preview-reference/*.archive待逐项迁移，不能声称全部专项已恢复。旧editor-performance.spec.ts仍仅是迁移前基线代码，切换引擎后不可直接沿用结果或运行口径；新基线另行建立。下方PR-109～113说明为历史阶段，check-webav-preview.mjs不再提供已删除的native-video分支。

先启动前端Vite，再在apps/web执行（不需要API）：

```powershell
$env:PREVIEW_LAB_URL = 'http://127.0.0.1:5173'
node e2e/check-webav-preview.mjs
```

不设变量时默认5176。脚本使用真实本地MP4、默认无头Edge，对比正式原生video及独立实验的三种读取；所有API由内存GET替身/拦截处理，不上传、不保存用户工程或调用模型。输出JSON和截图至node_modules/.cache/webav-preview-check，目录不提交。诊断包含切点真实绘制间隔、定位画面对照、解码器创建/释放、音频PCM调度；并非全格式精度/听感或长工程内存测试，原生video交接埋点与Canvas绘制间隔口径不同。默认实验页/labs/webav-preview仅DEV可用，正式编辑器尚未迁移。详见docs/webav-preview-lab.md。

PR-110真实工程结构小验证：`node e2e/check-project-preview.mjs`，沿用PREVIEW_LAB_URL。只放行内存GET工程与真实MP4/300秒WAV，不读写用户数据库。验证A→B→A、音乐后部短裁剪、8秒成片的黑尾字幕/音乐、素材单次读取、超限读媒体前拒绝及释放；不是新的性能基准或真实用户工程持久化E2E，也不进入默认CI。截图project-tail.png保存在同一忽略目录。

PR-111编辑器接入验证：同脚本加`--editor`，从编辑器修改未保存字幕后打开WebAV试用窗口。检查Canvas实际A→B→A、原video暂停、6.5秒时间线/返回交接、修改保留/编辑恢复、预览没有PUTPOST及资源释放；截图editor-preview.png。工程GET和可能的自动保存PUT仅为本浏览器内存响应，其他API禁止；无用户数据库或模型调用。该模式不是全量E2E或新的性能测量，不进默认CI。

PR-112更新：`--editor`沿同一流程验证主预览内联，不再要求弹窗；增加panel内画框边界/16:9、Space暂停续播无新读取、真实刻度点击1秒及Pointer拖至6.5秒/81.25%。原先窗口range定位已改为主时间线交互，截图仍为editor-preview.png。只验证有界快照预览，不代表任意边播边改或长工程内存/性能测量。

PR-113更新：`--editor`在暂停时直接编辑字幕，检查重建后及撤销/重做均保留6.5秒；成片第1秒分割保存A源1.4秒，视频手柄裁短后撤销，单素材预览返回同一暂停会话。暂停时允许原自动保存，PUT只回显内存并检查最新三轨快照，不再断言全程零PUT。原video暂停、Canvas/跟踪解码器释放仍检查；无用户DB/模型调用或新性能跑分，不进默认CI。
