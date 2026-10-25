import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getVideoTask } from '@/shared/api/videoTasks'
import EditorPage from '../EditorPage.vue'
import { requestTrimProposal, summarizeTrimResult, type EditorSnapshot, type TrimAgentReply } from '@/shared/api/editorAgent'
import { reactive } from 'vue'
import { getEditorProject, getEditorProjectList, saveEditorProject, type EditorProject } from '@/shared/api/editorProjects'
import { uploadEditorVideo } from '@/shared/api/assets'
import { readAssetDuration } from '../assetMetadata'

// 只在自动化测试中替代网络与路由，不调用真实付费服务。
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn<typeof getVideoTask>() }))
vi.mock('../assetMetadata', () => ({ readAssetDuration: vi.fn<typeof readAssetDuration>() }))
vi.mock('@/shared/api/editorProjects', async original => ({
  ...await original<typeof import('@/shared/api/editorProjects')>(),
  getEditorProject: vi.fn<typeof getEditorProject>(), getEditorProjectList: vi.fn<typeof getEditorProjectList>(), saveEditorProject: vi.fn<typeof saveEditorProject>(),
}))
vi.mock('@/shared/api/assets', async original => ({
  ...await original<typeof import('@/shared/api/assets')>(), uploadEditorVideo: vi.fn<typeof uploadEditorVideo>(),
}))
vi.mock('@/shared/api/editorAgent', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/editorAgent')>(),
  requestTrimProposal: vi.fn<typeof requestTrimProposal>(), summarizeTrimResult: vi.fn<typeof summarizeTrimResult>(),
}))
const routeState = vi.hoisted(() => ({ current: null as { params: { taskId?: string; projectId?: string } } | null, replace: vi.fn<(to: { name: string; params: { projectId: string } }) => Promise<void>>() }))
vi.mock('vue-router', () => ({
  RouterLink: { template: '<a><slot /></a>' },
  useRoute: () => routeState.current!,
  useRouter: () => ({ push: vi.fn<(path: string) => void>(), replace: routeState.replace }),
  onBeforeRouteLeave: vi.fn<() => void>(),
  onBeforeRouteUpdate: vi.fn<() => void>(),
}))

let wrapper: VueWrapper | undefined

beforeEach(() => {
  routeState.current = reactive({ params: { taskId: 'task-1' } })
  vi.mocked(getEditorProject).mockReset()
  vi.mocked(getEditorProjectList).mockReset().mockResolvedValue([])
  vi.mocked(saveEditorProject).mockReset()
  vi.mocked(uploadEditorVideo).mockReset().mockResolvedValue({ id: 'uploaded-asset' })
  vi.mocked(readAssetDuration).mockReset().mockResolvedValue(8)
  routeState.replace.mockReset().mockImplementation(async (to: { params: { projectId: string } }) => {
    routeState.current!.params = to.params
  })
  vi.mocked(requestTrimProposal).mockReset()
  vi.mocked(summarizeTrimResult).mockReset().mockResolvedValue('编辑器报告已应用本次裁剪，可以撤销。')
  vi.mocked(getVideoTask).mockResolvedValue({
    taskId: 'task-1',
    status: 'succeeded',
    assetId: 'asset-1',
    videoUrl: null,
    errorMessage: null,
    duration: 5,
  })
  // jsdom不播放媒体；单独模拟暂停，让测试专注于界面和范围数据。
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {})
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue()
  // 不依赖测试机器的刷新频率；需要检查终点时，由测试手动执行帧回调。
  vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
})

async function selectOneToFour() {
  const result = await openEditor()
  result.video.currentTime = 1
  await clickAction(result.page, '将当前位置设为起点')
  result.video.currentTime = 4
  await clickAction(result.page, '将当前位置设为终点')
  vi.mocked(result.video.pause).mockClear()
  return result
}

describe('独立编辑项目与保存恢复', () => {
  const saved = (id = 'project-a', asset = 'asset-a'): EditorProject => ({
    id, name: `项目${id}`, version: 1,
    snapshot: { assetId: asset, clips: [
      { id: 'later', assetId: asset, sourceStart: 3, sourceEnd: 5 },
      { id: 'early', assetId: asset, sourceStart: 0, sourceEnd: 2 },
    ], selectedClipId: 'early' },
  })
  const saveButton = (page: VueWrapper) => page.findAll('button').find(b => b.text() === '保存项目')!

  it('独立打开是空项目，不请求生成任务', async () => {
    routeState.current!.params = {}
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.text()).toContain('这是一个空项目')
    expect(wrapper.find('input[type="file"]').exists()).toBe(true)
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(getEditorProjectList).toHaveBeenCalledOnce()
  })
  it('列表失败不阻止独立上传，并明确提示', async () => {
    routeState.current!.params = {}
    vi.mocked(getEditorProjectList).mockRejectedValueOnce(new Error('offline'))
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.text()).toContain('仍可上传视频')
    expect(wrapper.get('input[type="file"]').attributes('disabled')).toBeUndefined()
  })
  it('上传持久资产后播放，没有taskId也能向Agent提供快照', async () => {
    routeState.current!.params = {}
    wrapper = mount(EditorPage)
    await flushPromises()
    const file = new File(['test'], 'cat.mp4', { type: 'video/mp4' })
    const input = wrapper.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [file] })
    await input.trigger('change')
    await flushPromises()
    expect(uploadEditorVideo).toHaveBeenCalledWith(file)
    expect(wrapper.get('video').attributes('src')).toBe('/api/assets/uploaded-asset/file')
    const video = wrapper.get('video').element as HTMLVideoElement
    Object.defineProperty(video, 'duration', { value: 5 })
    await wrapper.get('video').trigger('loadedmetadata')
    await wrapper.get('#trim-instruction').setValue('保留1到4秒')
    vi.mocked(requestTrimProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '请确认', proposal: null }))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    const snapshot = vi.mocked(requestTrimProposal).mock.calls[0]![0].snapshot
    expect(snapshot).toMatchObject({ assetId: 'uploaded-asset', duration: 5 })
    expect(snapshot.taskId).toBeUndefined()
    expect(getVideoTask).not.toHaveBeenCalled()
  })
  it('按projectId恢复顺序和范围，元数据不会重置为完整片段，也不产生撤销历史', async () => {
    routeState.current!.params = { projectId: 'project-a' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
    const { page } = await openEditor()
    expect(clipLabels(page)).toEqual(['片段1：3.00～5.00秒', '片段2：0.00～2.00秒'])
    expectRange(page, '0.00', '2.00', '2.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.text()).toContain('已保存')
    expect(getVideoTask).not.toHaveBeenCalled()
  })
  it('已保存的空项目上传视频后仍是未保存，不能把元数据初始化当成保存成功', async () => {
    routeState.current!.params = { projectId: 'empty' }
    vi.mocked(getEditorProject).mockResolvedValue({ id: 'empty', name: '空项目', version: 1, snapshot: { assetId: null, clips: [], selectedClipId: null } })
    wrapper = mount(EditorPage)
    await flushPromises()
    const input = wrapper.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['test'], 'a.mp4')] })
    await input.trigger('change')
    await flushPromises()
    const video = wrapper.get('video')
    Object.defineProperty(video.element, 'duration', { value: 5 })
    await video.trigger('loadedmetadata')
    expect(wrapper.get('.project-toolbar').text()).toContain('未保存')
    expect(saveEditorProject).not.toHaveBeenCalled()
  })
  it('切项目隔离旧读取，不让A晚返回覆盖B', async () => {
    routeState.current!.params = { projectId: 'a' }
    let resolveA!: (value: EditorProject) => void
    vi.mocked(getEditorProject).mockReturnValueOnce(new Promise(resolve => { resolveA = resolve })).mockResolvedValueOnce(saved('b', 'asset-b'))
    wrapper = mount(EditorPage)
    routeState.current!.params = { projectId: 'b' }
    await flushPromises()
    resolveA(saved('a', 'asset-a'))
    await flushPromises()
    expect(wrapper.get('video').attributes('src')).toBe('/api/assets/asset-b/file')
    expect(wrapper.get('.project-toolbar input').element).toHaveProperty('value', '项目b')
  })
  it('保存期间的新编辑仍是未保存，第一次保存更新项目地址但不重置内容', async () => {
    const { page, video } = await openEditor()
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await saveButton(page).trigger('click')
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    finish({ id: 'new-project', version: 1, ...submitted })
    await flushPromises()
    expectRange(page, '1.00', '5.00', '4.00')
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    expect(routeState.replace).toHaveBeenCalledWith({ name: 'project-editor', params: { projectId: 'new-project' } })
    expect(getEditorProject).not.toHaveBeenCalled()
  })
  it('同一项目第二次保存携带版本，不新建另一个项目', async () => {
    routeState.current!.params = { projectId: 'project-a' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({ ...input, id: existing!.id, version: existing!.version + 1 }))
    await saveButton(page).trigger('click')
    await flushPromises()
    expect(saveEditorProject).toHaveBeenCalledWith(expect.anything(), { id: 'project-a', version: 1 })
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await saveButton(page).trigger('click')
    await flushPromises()
    expect(vi.mocked(saveEditorProject).mock.calls[1]![1]).toEqual({ id: 'project-a', version: 2 })
  })
  it('保存失败保留编辑，显示错误且允许手动重试', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    vi.mocked(saveEditorProject).mockRejectedValueOnce(new Error('项目版本冲突'))
    await saveButton(page).trigger('click')
    await flushPromises()
    expect(page.text()).toContain('项目版本冲突')
    expectRange(page, '1.00', '5.00', '4.00')
    expect(saveButton(page).attributes('disabled')).toBeUndefined()
    expect(page.get('.project-toolbar').text()).toContain('未保存')
  })
  it('恢复区间超出真实媒体时明确失败，不覆盖保存记录或自动保存', async () => {
    routeState.current!.params = { projectId: 'project-a' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
    const { page } = await openEditor(3)
    expect(page.text()).toContain('保存的片段超出当前素材范围')
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(saveButton(page).attributes('disabled')).toBeDefined()
  })
  it('旧保存晚返回不能改变新项目的名称和版本', async () => {
    const { page } = await openEditor()
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await saveButton(page).trigger('click')
    vi.mocked(getEditorProject).mockResolvedValue(saved('b', 'asset-b'))
    routeState.current!.params = { projectId: 'b' }
    await flushPromises()
    finish(saved('old', 'asset-old'))
    await flushPromises()
    expect(page.get('.project-toolbar input').element).toHaveProperty('value', '项目b')
    expect(routeState.replace).not.toHaveBeenCalled()
  })
})

describe('项目多素材与逐片段切源', () => {
  async function importB(page: VueWrapper) {
    const input = page.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', {
      configurable: true, value: [new File(['video'], 'B.mp4', { type: 'video/mp4' })],
    })
    await input.trigger('change')
    await flushPromises()
  }
  async function metadata(page: VueWrapper, duration: number) {
    const node = page.get('video')
    Object.defineProperty(node.element, 'duration', { configurable: true, value: duration })
    await node.trigger('loadedmetadata')
  }
  const saveButton = (page: VueWrapper) => page.findAll('button').find(b => b.text() === '保存项目')!
  const savedInput = () => {
    const calls = vi.mocked(saveEditorProject).mock.calls
    return calls[calls.length - 1]![0]
  }

  it('第二素材读取成功后才入轨，整次导入只产生一条撤销；重做复用原资产和片段ID', async () => {
    const { page } = await openEditor()
    await importB(page)
    expect(readAssetDuration).toHaveBeenCalledWith('uploaded-asset', expect.any(AbortSignal))
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒', '片段2：0.00～8.00秒'])
    expect(page.get('video').attributes('src')).toBe('/api/assets/uploaded-asset/file')
    await metadata(page, 8)
    expectRange(page, '0.00', '8.00', '8.00')
    vi.mocked(saveEditorProject).mockRejectedValue(new Error('test-only'))
    await saveButton(page).trigger('click'); await flushPromises()
    const beforeUndo = structuredClone(savedInput())
    expect(beforeUndo.snapshot.assets).toEqual([
      { id: 'asset-1', name: '生成视频', duration: 5 },
      { id: 'uploaded-asset', name: 'B.mp4', duration: 8 },
    ])
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    await metadata(page, 5)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await metadata(page, 8)
    await saveButton(page).trigger('click'); await flushPromises()
    expect(savedInput()).toEqual(beforeUndo)
    expect(uploadEditorVideo).toHaveBeenCalledOnce()
    expect(actionButton(page, '预览成片').attributes('disabled')).toBeDefined()
    expect(page.text()).toContain('跨文件自动连播将在下一步接入')
  })
  it('元数据失败保留原时间线、播放文件及重做分支', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '撤销编辑')
    vi.mocked(readAssetDuration).mockRejectedValueOnce(new Error('读取素材失败'))
    await importB(page)
    expect(page.text()).toContain('读取素材失败')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(page.get('video').element).toBe(video)
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '5.00', '4.00')
  })
  it('导入未完成时不接受时间线编辑，失败后恢复操作', async () => {
    const { page, video } = await openEditor()
    let fail!: (error: Error) => void
    vi.mocked(readAssetDuration).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await importB(page)
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    expectRange(page, '0.00', '5.00', '5.00')
    fail(new Error('bad metadata')); await flushPromises()
    expect(actionButton(page, '将当前位置设为起点').attributes('disabled')).toBeUndefined()
  })
  it('同一素材可再次入轨，片段ID独立，不重新上传或读取任务', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    await page.findAll('.project-assets button')[1]!.trigger('click')
    expect(clipLabels(page)).toHaveLength(3)
    vi.mocked(saveEditorProject).mockRejectedValue(new Error('test-only'))
    await saveButton(page).trigger('click'); await flushPromises()
    const s = savedInput().snapshot
    expect(s.assets).toHaveLength(2)
    expect(s.clips[1]!.assetId).toBe(s.clips[2]!.assetId)
    expect(s.clips[1]!.id).not.toBe(s.clips[2]!.id)
    expect(uploadEditorVideo).toHaveBeenCalledOnce()
    expect(getVideoTask).toHaveBeenCalledOnce()
  })
  it('切源后旧节点的元数据和错误不覆盖新素材；加载期间仍可切回A', async () => {
    const { page, video: oldA } = await openEditor()
    await importB(page)
    const oldB = page.get('video').element
    await page.findAll('.clip-item')[0]!.trigger('click')
    oldB.dispatchEvent(new Event('error'))
    oldA.dispatchEvent(new Event('loadedmetadata'))
    await flushPromises()
    expect(page.get('video').element).not.toBe(oldA)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(page.text()).not.toContain('视频加载失败')
    await metadata(page, 5)
    expectRange(page, '0.00', '5.00', '5.00')
    await page.findAll('.clip-item')[1]!.trigger('click'); await metadata(page, 8)
    await clickAction(page, '预览所选区间')
    expect(page.get('video').element.play).toHaveBeenCalled()
    expectRange(page, '0.00', '8.00', '8.00')
  })
  it('保存恢复分别校验每份素材范围，不拿较短B时长校验A，也不清空编辑历史', async () => {
    routeState.current!.params = { projectId: 'two' }
    vi.mocked(getEditorProject).mockResolvedValue({ id: 'two', name: '两个视频', version: 2, snapshot: {
      assetId: 'asset-a', assets: [
        { id: 'asset-a', name: 'A', duration: 8 }, { id: 'asset-b', name: 'B', duration: 3 },
      ], clips: [
        { id: 'ca', assetId: 'asset-a', sourceStart: 0, sourceEnd: 8 },
        { id: 'cb', assetId: 'asset-b', sourceStart: 1, sourceEnd: 3 },
      ], selectedClipId: 'cb',
    } })
    const { page, video } = await openEditor(3)
    expectRange(page, '1.00', '3.00', '2.00')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    await page.findAll('.clip-item')[0]!.trigger('click'); await metadata(page, 8)
    await clickAction(page, '撤销编辑'); await metadata(page, 3)
    expectRange(page, '1.00', '3.00', '2.00')
    expect(clipLabels(page)).toHaveLength(2)
    await page.get('#trim-instruction').setValue('保留1到2秒')
    vi.mocked(requestTrimProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '确认', proposal: null }))
    await page.get('form').trigger('submit'); await flushPromises()
    expect(vi.mocked(requestTrimProposal).mock.calls[0]![0].snapshot).toMatchObject({ projectId: 'two', assetId: 'asset-b', duration: 3 })
  })
  it('生成入口新导入B时，Agent不能把任务A的taskId配给B', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    await page.get('#trim-instruction').setValue('保留1到4秒')
    vi.mocked(requestTrimProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '确认', proposal: null }))
    await page.get('form').trigger('submit'); await flushPromises()
    const s = vi.mocked(requestTrimProposal).mock.calls[0]![0].snapshot
    expect(s.assetId).toBe('uploaded-asset')
    expect(s.taskId).toBeUndefined()
    expect(s.projectId).toBeUndefined()
  })
  it('跨素材点击成片位置后，等待对应文件元数据再定位到它的源时间', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    await page.findAll('.clip-item')[0]!.trigger('click'); await metadata(page, 5)
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 1300 } as DOMRect)
    // 轴13秒，点成片第7秒，应定位到B的第2秒，而非写入A的第7秒。
    await page.get('.timeline-body').trigger('click', { clientX: 800 })
    expect(page.get('video').attributes('src')).toBe('/api/assets/uploaded-asset/file')
    await metadata(page, 8)
    expect((page.get('video').element as HTMLVideoElement).currentTime).toBe(2)
  })
  it('B加载失败仍可选回A，重试B不会清空已有撤销历史', async () => {
    const { page } = await openEditor()
    await importB(page)
    await page.get('video').trigger('error')
    expect(page.text()).toContain('视频加载失败')
    await page.findAll('.clip-item')[0]!.trigger('click'); await metadata(page, 5)
    expectRange(page, '0.00', '5.00', '5.00')
    await page.findAll('.clip-item')[1]!.trigger('click'); await metadata(page, 8)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '撤销编辑'); await metadata(page, 5)
    expect(clipLabels(page)).toHaveLength(1)
  })
  it('按下另一素材先切源，不在加载途中捕获排序；就绪后能跨素材排序并撤销', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    const first = prepareClipReorder(page, 0)
    await pointer(first.clip, 'pointerdown', 150)
    expect(first.setPointerCapture).not.toHaveBeenCalled()
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    await metadata(page, 5)
    const { clip } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 150)
    await pointer({ element: window }, 'pointermove', 700)
    await pointer({ element: window }, 'pointerup', 700)
    expect(clipLabels(page)).toEqual(['片段1：0.00～8.00秒', '片段2：0.00～5.00秒'])
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒', '片段2：0.00～8.00秒'])
  })
  it('切项目取消元数据探测，晚到导入不加入另一个项目', async () => {
    const { page } = await openEditor()
    let finish!: (n: number) => void
    vi.mocked(readAssetDuration).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await importB(page)
    const signal = vi.mocked(readAssetDuration).mock.calls[0]![1]
    routeState.current!.params = {}
    await flushPromises()
    expect(signal.aborted).toBe(true)
    finish(8); await flushPromises()
    expect(page.findAll('.clip-item')).toHaveLength(0)
    expect(page.findAll('.project-assets li')).toHaveLength(0)
  })
})

describe('所选区间预览', () => {
  it('每次从裁剪起点开始播放，不修改范围、素材地址或重新请求任务', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    expect(video.play).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('停止区间预览')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('绘制帧发现超过终点时暂停并校正播放头，之后可以再次预览', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 4.08
    const calls = vi.mocked(requestAnimationFrame).mock.calls
    const callback = calls[calls.length - 1]![0]
    callback(0)
    await flushPromises()
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(video.currentTime).toBe(4)
    // 素材1～4秒已是完整的3秒成片，素材第4秒就是成片终点。
    expect(page.get('.timeline-playhead').attributes('style')).toContain('100%')
    expect(page.text()).toContain('预览所选区间')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(1)
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    expect(video.play).toHaveBeenCalledTimes(2)
  })

  it('timeupdate也能守住终点并取消待执行的帧检查', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 4
    await page.get('video').trigger('timeupdate')
    expect(video.pause).toHaveBeenCalledTimes(1)
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  })

  it('预览期间的跳转受范围约束，停止后可以查看完整素材', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    video.currentTime = 0.5
    await page.get('video').trigger('seeking')
    expect(video.currentTime).toBe(1)
    await clickAction(page, '停止区间预览')
    video.currentTime = 4.5
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(4.5)
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it('区间预览时点击成片轴右侧之外会停在成片终点', async () => {
    const { page, video } = await selectOneToFour()
    const timeline = page.get('.timeline-body')
    vi.spyOn(timeline.element, 'getBoundingClientRect').mockReturnValue({
      left: 100, width: 500,
    } as DOMRect)
    await clickAction(page, '预览所选区间')
    // 轴的右边界为100+500=600；650才是真正点击轴外。
    await timeline.trigger('click', { clientX: 650 })
    expect(video.currentTime).toBe(4)
    // 退出预览和定位都可以暂停；业务要求是停止播放，而非只准调用一次pause。
    expect(video.pause).toHaveBeenCalled()
    expect(page.text()).not.toContain('停止区间预览')
  })

  it.each(['pause', 'ended'])('原生%s事件退出区间预览并清理检查', async (event) => {
    const { page } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await page.get('video').trigger(event)
    expect(page.text()).not.toContain('停止区间预览')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
  })

  it('修改范围会结束当前预览，下次使用新范围', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await clickAction(page, '恢复完整范围')
    expect(video.pause).toHaveBeenCalledTimes(1)
    expectRange(page, '0.00', '5.00', '5.00')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(0)
  })

  it('play失败时显示可重试提示，不破坏裁剪范围', async () => {
    const { page, video } = await selectOneToFour()
    vi.mocked(video.play).mockRejectedValueOnce(new Error('播放被拒绝'))
    await clickAction(page, '预览所选区间')
    await flushPromises()
    expect(page.text()).toContain('区间预览未能开始')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '预览所选区间')
    expect(page.text()).not.toContain('区间预览未能开始')
    expect(page.text()).toContain('停止区间预览')
  })

  it('停止后重新预览，旧play失败不能中断新预览', async () => {
    const { page, video } = await selectOneToFour()
    let rejectOldPlay!: (reason: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectOldPlay = reject
    }))
    await clickAction(page, '预览所选区间')
    await clickAction(page, '停止区间预览')
    await clickAction(page, '预览所选区间')
    rejectOldPlay(new Error('旧播放已中断'))
    await flushPromises()
    expect(page.text()).toContain('停止区间预览')
    expect(page.text()).not.toContain('区间预览未能开始')
  })

  it('视频错误时退出预览', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '预览所选区间')
    await page.get('video').trigger('error')
    expect(page.text()).toContain('视频加载失败')
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalledTimes(1)
  })

  it('卸载页面时暂停并取消帧检查，忽略尚未完成的play结果', async () => {
    const { page, video } = await selectOneToFour()
    let rejectPlay!: (reason: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectPlay = reject
    }))
    await clickAction(page, '预览所选区间')
    page.unmount()
    wrapper = undefined
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalledTimes(1)
    rejectPlay(new Error('页面已卸载'))
    await flushPromises()
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = undefined
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

async function openEditor(duration = 5) {
  const page = mount(EditorPage)
  wrapper = page
  await flushPromises()

  const video = page.get('video').element as HTMLVideoElement
  // 这里代表浏览器读到的实际时长，可以与接口的duration不同。
  Object.defineProperty(video, 'duration', { configurable: true, value: duration })
  Object.defineProperty(video, 'currentTime', {
    configurable: true,
    writable: true,
    value: 0,
  })
  await page.get('video').trigger('loadedmetadata')
  return { page, video }
}

async function clickAction(page: VueWrapper, label: string) {
  const button = page.findAll('.trim-actions button').find((item) => item.text() === label)
  if (!button) throw new Error(`未找到按钮：${label}`)
  await button.trigger('click')
}

function expectRange(page: VueWrapper, start: string, end: string, duration: string) {
  const panel = page.get('.property-panel').text()
  expect(panel).toContain(`起点：${start} 秒`)
  expect(panel).toContain(`终点：${end} 秒`)
  expect(panel).toContain(`保留时长：${duration} 秒`)
}

// jsdom不提供真实的指针捕获和布局，测试中明确替代；不把它当作浏览器拖拽验收。
function prepareHandles(page: VueWrapper, width = 500) {
  vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({
    left: 100, width,
  } as DOMRect)
  const start = page.get('.trim-handle-start')
  const end = page.get('.trim-handle-end')
  for (const handle of [start, end]) {
    let capturedId: number | null = null
    Object.defineProperties(handle.element, {
      setPointerCapture: { configurable: true, value: vi.fn<(id: number) => void>(id => { capturedId = id }) },
      hasPointerCapture: { configurable: true, value: vi.fn<(id: number) => boolean>(id => capturedId === id) },
      releasePointerCapture: { configurable: true, value: vi.fn<(id: number) => void>(() => { capturedId = null }) },
    })
  }
  return { start, end }
}

async function pointer(handle: { element: EventTarget }, type: string, clientX: number,
  extra: Partial<PointerEvent> = {}) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.defineProperties(event, Object.fromEntries(Object.entries({
    pointerId: 1, isPrimary: true, button: 0, clientX, ...extra,
  }).map(([key, value]) => [key, { value }])))
  handle.element.dispatchEvent(event)
  await flushPromises()
}

describe('时间线手柄拖拽裁剪', () => {
  it('拖拽产生长小数后，媒体时间截短不能触发反复定位', async () => {
    const { page, video } = await openEditor(5.041667)
    const { start } = prepareHandles(page, 1168)
    let mediaTime = 0
    // 真实浏览器中可读回0.988477，而请求值为0.988477519...。
    // 与原来的普通可写数字不同，这里模拟媒体时间存储精度。
    const writeTime = vi.fn<(time: number) => void>(time => {
      mediaTime = Math.floor(time * 1_000_000) / 1_000_000
    })
    Object.defineProperty(video, 'currentTime', {
      configurable: true,
      get: () => mediaTime,
      set: writeTime,
    })
    await pointer(start, 'pointerdown', 9)
    await pointer(start, 'pointerup', 238)
    writeTime.mockClear()
    await clickAction(page, '预览所选区间')

    expect(video.currentTime).toBe(0.988477)
    expect(video.play).toHaveBeenCalledTimes(1)
    await page.get('video').trigger('seeking')
    await page.get('video').trigger('timeupdate')
    const calls = vi.mocked(requestAnimationFrame).mock.calls
    calls[calls.length - 1]![0](0)
    // 只在开始时跳到起点；事件和绘制帧不能再次定位而打断解码。
    expect(writeTime).toHaveBeenCalledTimes(1)
    mediaTime = 1.2
    await page.get('video').trigger('timeupdate')
    expect(page.get('.preview-time').text()).toContain('素材： 1.2 / 5.0 秒')
    expect(page.get('.preview-time').text()).toContain('成片定位： 0.2 / 4.1 秒')
    expect(page.text()).toContain('停止区间预览')
  })

  it('拖动左右边缘更新草稿，松手提交，后续预览使用新范围', async () => {
    const { page, video } = await openEditor()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 96)
    expect((start.element as HTMLElement).setPointerCapture).toHaveBeenCalledWith(1)
    expect(video.pause).toHaveBeenCalled()
    expect(page.get('video').attributes('controls')).toBeUndefined()
    await pointer(start, 'pointermove', 196)
    expectRange(page, '1.00', '5.00', '4.00')
    expect(page.text()).toContain('松手确认')
    expect(video.currentTime).toBe(1)
    await pointer(start, 'pointerup', 196)
    expect(page.text()).not.toContain('松手确认')
    expect((start.element as HTMLElement).releasePointerCapture).toHaveBeenCalledWith(1)
    await pointer(start, 'lostpointercapture', 196)
    expectRange(page, '1.00', '5.00', '4.00')

    await pointer(end, 'pointerdown', 606)
    // 第一次提交后轴长为4秒，500px中的125px才对应1秒。
    await pointer(end, 'pointermove', 481)
    expectRange(page, '1.00', '4.00', '3.00')
    await pointer(end, 'pointerup', 481)
    expect(page.get('.video-clip').attributes('style')).toContain('left: 0%')
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(1)
    video.currentTime = 4
    await page.get('video').trigger('timeupdate')
    expect(page.text()).not.toContain('停止区间预览')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('move不累加偏移，松手时采用最后位置', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await pointer(start, 'pointermove', 200)
    expectRange(page, '1.00', '5.00', '4.00')
    await pointer(start, 'pointerup', 250)
    expectRange(page, '1.50', '5.00', '3.50')
    expect(page.text()).not.toContain('松手确认')
  })

  it('同样位移在不同时间线宽度下换算正确', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page, 1000)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 200)
    expectRange(page, '0.50', '5.00', '4.50')
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
  })

  it('拖出素材边界时限制在原片范围内', async () => {
    const { page } = await selectOneToFour()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 200)
    await pointer(start, 'pointermove', -1000)
    await pointer(start, 'pointerup', -1000)
    expectRange(page, '0.00', '4.00', '4.00')
    await pointer(end, 'pointerdown', 500)
    await pointer(end, 'pointerup', 2000)
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it.each(['start', 'end'] as const)('拖动%s不能越过另一端，至少保留0.1秒', async (edge) => {
    const { page } = await selectOneToFour()
    const handles = prepareHandles(page)
    await pointer(handles[edge], 'pointerdown', 200)
    const target = edge === 'start' ? 2000 : -1000
    await pointer(handles[edge], 'pointerup', target)
    if (edge === 'start') expectRange(page, '3.90', '4.00', '0.10')
    else expectRange(page, '1.00', '1.10', '0.10')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it('极短原片仍可完整保留', async () => {
    const { page } = await openEditor(0.05)
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 400)
    expectRange(page, '0.00', '0.05', '0.05')
    expect(page.find('.trim-error').exists()).toBe(false)
  })

  it.each(['pointercancel', 'lostpointercapture', 'Escape', 'blur', 'resize'])(
    '%s取消草稿并恢复拖动前的位置与范围', async (reason) => {
      const { page, video } = await selectOneToFour()
      video.currentTime = 2.5
      const { start } = prepareHandles(page)
      await pointer(start, 'pointerdown', 200)
      await pointer(start, 'pointermove', 300)
      // 按下时轴长3秒；100/500*3=0.6秒，不再按原素材5秒计算。
      expectRange(page, '1.60', '4.00', '2.40')
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'blur' || reason === 'resize') window.dispatchEvent(new Event(reason))
      else await pointer(start, reason, 300)
      await flushPromises()
      expectRange(page, '1.00', '4.00', '3.00')
      expect(video.currentTime).toBe(2.5)
      expect(page.text()).not.toContain('松手确认')
      await pointer(start, 'pointerup', 300)
      expectRange(page, '1.00', '4.00', '3.00')
    },
  )

  it('忽略其他指针，且拖动期间禁用范围按钮和区间预览', async () => {
    const { page, video } = await openEditor()
    const { start, end } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(end, 'pointerdown', 600, { pointerId: 2 })
    await pointer(start, 'pointermove', 300, { pointerId: 2 })
    await pointer(start, 'pointerup', 300, { pointerId: 2 })
    await pointer(start, 'pointercancel', 300, { pointerId: 2 })
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.text()).toContain('松手确认')
    expect(page.findAll('.trim-actions button').every((button) => button.attributes('disabled') !== undefined)).toBe(true)
    await clickAction(page, '预览所选区间')
    expect(video.play).not.toHaveBeenCalled()
    await pointer(start, 'pointerup', 200)
    expectRange(page, '1.00', '5.00', '4.00')
  })

  it.each([{ button: 2 }, { isPrimary: false }])('忽略非主指针或非左键 %o', async (extra) => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100, extra)
    expect((start.element as HTMLElement).setPointerCapture).not.toHaveBeenCalled()
    expect(page.text()).not.toContain('松手确认')
  })

  it('无有效宽度时不能开始拖动', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page, 0)
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).not.toContain('松手确认')
  })

  it('开始拖动会停止正在进行的区间预览', async () => {
    const { page } = await selectOneToFour()
    const { start } = prepareHandles(page)
    await clickAction(page, '预览所选区间')
    await pointer(start, 'pointerdown', 200)
    expect(cancelAnimationFrame).toHaveBeenCalledWith(1)
    expect(page.text()).not.toContain('停止区间预览')
  })

  it('手柄点击和松手补发的click不会误触定位，下一次正常点击仍可定位', async () => {
    const { page, video } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointerup', 200)
    await start.trigger('click', { clientX: 300 })
    expect(video.currentTime).toBe(1)
    const timeline = page.get('.timeline-body')
    await timeline.trigger('click', { clientX: 300 })
    expect(video.currentTime).toBe(1)
    await pointer(timeline, 'pointerdown', 400)
    await timeline.trigger('click', { clientX: 400 })
    // 当前保留素材1～5，成片第2.4秒对应素材第3.4秒。
    expect(video.currentTime).toBeCloseTo(3.4)
  })

  it('捕获失败时提示重试，不留下拖动状态', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    vi.mocked((start.element as HTMLElement).setPointerCapture).mockImplementationOnce(() => {
      throw new Error('指针已结束')
    })
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).toContain('未能开始拖动')
    expect(page.text()).not.toContain('松手确认')
    await pointer(start, 'pointerdown', 100)
    expect(page.text()).not.toContain('未能开始拖动')
  })

  it.each(['error', 'unmount'])('%s时释放捕获和窗口监听', async (reason) => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    const removeListener = vi.spyOn(window, 'removeEventListener')
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 200)
    if (reason === 'error') await page.get('video').trigger('error')
    else { page.unmount(); wrapper = undefined }
    expect((start.element as HTMLElement).releasePointerCapture).toHaveBeenCalledWith(1)
    for (const type of ['keydown', 'blur', 'resize']) {
      expect(removeListener).toHaveBeenCalledWith(type, expect.any(Function))
    }
  })
})

function trimReply(snapshot: EditorSnapshot, start = 1, end = 4): TrimAgentReply {
  return {
    snapshot, message: '建议保留1到4秒，确认后才会应用。',
    proposal: { range: { start, end }, call: { id: 'call-trim-1', type: 'function',
      function: { name: 'trim_video', arguments: JSON.stringify({ start, end, message: '建议保留1到4秒' }) } } },
  }
}
async function askTrim(page: VueWrapper) {
  await page.get('#trim-instruction').setValue('保留第1到第4秒，不要重新生成')
  await page.get('.agent-trim-form').trigger('submit')
  await flushPromises()
}
async function agentAction(page: VueWrapper, label: string) {
  const button = page.findAll('.agent-trim-actions button').find(item => item.text() === label)
  if (!button) throw new Error(`未找到Agent按钮：${label}`)
  await button.trigger('click')
  await flushPromises()
}
function actionButton(page: VueWrapper, label: string) {
  return page.findAll('.trim-actions button').find(item => item.text() === label)!
}

describe('Agent建议、确认与人工编辑共用历史', () => {
  beforeEach(() => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot))
  })

  it('建议和预览不改正式范围，预览按建议终点停止，不增加撤销记录', async () => {
    const { page, video } = await openEditor()
    await askTrim(page)
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    await agentAction(page, '预览建议区间')
    expect(video.currentTime).toBe(1)
    expectRange(page, '0.00', '5.00', '5.00')
    video.currentTime = 4.2
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(4)
    expect(page.text()).not.toContain('正在预览 AI 建议区间')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('确认才应用；一次应用一次撤销，重做不再请求模型，原文件不变', async () => {
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(summarizeTrimResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      result: { status: 'applied', range: { start: 1, end: 4 }, revision: 2 },
      call: expect.objectContaining({ id: 'call-trim-1' }),
    }), expect.any(AbortSignal))
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.text()).toContain('可能已撤销')
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(requestTrimProposal).toHaveBeenCalledTimes(1)
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('等待建议期间手动修改又撤销，即使范围相同，旧建议仍因版本变化而过期', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    vi.mocked(requestTrimProposal).mockImplementation(input => {
      snapshot = input.snapshot
      return new Promise(resolve => { finish = resolve })
    })
    const { page, video } = await openEditor()
    await askTrim(page)
    video.currentTime = 0.5
    await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '撤销编辑')
    finish(trimReply(snapshot))
    await flushPromises()
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('建议返回后手动编辑也使它过期；放弃建议不改变范围和历史', async () => {
    const { page, video } = await openEditor()
    await askTrim(page)
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '放弃建议')
    expectRange(page, '2.00', '5.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('建议无变化时不产生空历史，结果明确为unchanged', async () => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot, 0, 5))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeTrimResult).toHaveBeenCalledWith(expect.objectContaining({
      result: { status: 'unchanged', range: { start: 0, end: 5 }, revision: 1 },
    }), expect.any(AbortSignal))
  })

  it('模型只澄清时没有应用入口；请求失败保留用户输入', async () => {
    vi.mocked(requestTrimProposal).mockImplementationOnce(async input => ({
      snapshot: input.snapshot, message: '请指定保留哪个时间段', proposal: null,
    })).mockRejectedValueOnce(new Error('文本模型暂不可用'))
    const { page } = await openEditor()
    await askTrim(page)
    expect(page.text()).toContain('请指定保留哪个时间段')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    await askTrim(page)
    expect(page.text()).toContain('文本模型暂不可用')
    expect((page.get('#trim-instruction').element as HTMLTextAreaElement).value).toContain('保留第1到第4秒')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('越界建议不显示可执行入口，也不改变范围', async () => {
    vi.mocked(requestTrimProposal).mockImplementation(async input => trimReply(input.snapshot, 1, 6))
    const { page } = await openEditor()
    await askTrim(page)
    expect(page.text()).toContain('区间无效')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('应用结果总结失败不回滚裁剪，仍可撤销，不自动重试模型', async () => {
    vi.mocked(summarizeTrimResult).mockRejectedValueOnce(new Error('总结超时'))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(page.text()).toContain('裁剪已应用，仍可撤销')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
  })

  it('结果总结未返回时，重复应用不会重复记录；晚到说明不覆盖后续人工修改', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeTrimResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { page, video } = await openEditor()
    await askTrim(page)
    const applyButton = page.findAll('.agent-trim-actions button').find(button => button.text() === '应用建议')!
    await agentAction(page, '应用建议')
    // 即使复用已移除按钮的旧事件处理器，执行函数也会拒绝再次应用。
    await applyButton.trigger('click')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    finish('那次应用保留了1到4秒')
    await flushPromises()
    expectRange(page, '2.00', '4.00', '2.00')
    expect(page.text()).toContain('只记录那次应用的结果')
    expect(summarizeTrimResult).toHaveBeenCalledTimes(1)
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('拖动期间不能应用建议；取消手势不使建议过期', async () => {
    const { page } = await openEditor()
    await askTrim(page)
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await agentAction(page, '应用建议')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    await pointer(start, 'pointercancel', 150)
    expect(page.text()).not.toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it('媒体错误后忽略晚到建议，不能隐式应用', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    await page.get('video').trigger('error')
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
    page.unmount(); wrapper = undefined
  })

  it('卸载页面后中止接收，晚到结果不会调用执行反馈', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    page.unmount(); wrapper = undefined
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('同一页面切换素材后取消旧建议，晚到响应不进入新素材', async () => {
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    vi.mocked(getVideoTask).mockResolvedValueOnce({
      taskId: 'task-2', status: 'succeeded', assetId: 'asset-2', duration: 5, videoUrl: null, errorMessage: null,
    })
    routeState.current!.params.taskId = 'task-2'
    await flushPromises()
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-2/file')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('请求新建议时清理旧总结，旧总结晚到不能清空或覆盖新回复', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeTrimResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    await askTrim(page)
    expect(page.find('.agent-trim-actions').exists()).toBe(true)
    finish('旧总结不能进入新建议')
    await flushPromises()
    expect(page.text()).not.toContain('旧总结不能进入新建议')
    expect(page.find('.agent-trim-actions').exists()).toBe(true)
  })
})

describe('人工裁剪的撤销与重做专项', () => {
  it('连续撤销/重做保持顺序，恢复操作不生成新历史', async () => {
    const { page } = await selectOneToFour()
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '5.00', '4.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '4.00', '3.00')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
  })

  it('撤销后新修改清空旧重做分支；无变化和非法范围不清空', async () => {
    const { page, video } = await selectOneToFour()
    await clickAction(page, '撤销编辑')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 0.5
    await clickAction(page, '将当前位置设为终点')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    video.currentTime = 3
    await clickAction(page, '将当前位置设为终点')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
    expectRange(page, '1.00', '3.00', '2.00')
  })

  it('一次手势只有一次历史，move/取消不记录；重复元数据不覆盖编辑和历史', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    await pointer(start, 'pointermove', 200)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await pointer(start, 'pointerup', 200)
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 180)
    await pointer(start, 'pointercancel', 180)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await page.get('video').trigger('loadedmetadata')
    expectRange(page, '1.00', '5.00', '4.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
  })
})

// 检查用户可见的列表，不依赖组件内部的ref或手动暴露编辑状态。
function clipLabels(page: VueWrapper) {
  return page.findAll('.clip-item').map(item => item.text().replace(/\s/g, ''))
}

describe('片段分割、选择与建议目标隔离', () => {
  it('一次分割一次历史，选择不增加历史，重做不重新生成片段ID或请求媒体', async () => {
    const uuid = vi.spyOn(crypto, 'randomUUID')
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expectRange(page, '0.00', '2.00', '2.00')
    expect(uuid).toHaveBeenCalledTimes(2)

    await page.findAll('.clip-item')[1]!.trigger('click')
    expectRange(page, '2.00', '5.00', '3.00')
    expect(video.currentTime).toBe(2)
    expect(page.findAll('.clip-item')[1]!.classes()).toContain('is-selected')
    await clickAction(page, '预览所选区间')
    expect(video.currentTime).toBe(2)
    video.currentTime = 5.1
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(5)
    expect(page.text()).not.toContain('停止区间预览')

    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expectRange(page, '0.00', '2.00', '2.00')
    expect(uuid).toHaveBeenCalledTimes(2)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(requestTrimProposal).not.toHaveBeenCalled()
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('分割已裁剪范围使用原素材绝对时间，撤销先恢复裁剪范围而非完整素材', async () => {
    const { page, video } = await selectOneToFour()
    video.currentTime = 2
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：1.00～2.00秒', '片段2：2.00～4.00秒'])
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：1.00～4.00秒'])
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it.each([0, 5, -1, 6, 0.05, 4.95, NaN, Infinity])(
    '非法或过短分割位置%s不改变列表或新增历史', async time => {
      const { page, video } = await openEditor()
      video.currentTime = time
      await clickAction(page, '分割')
      expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
      expectRange(page, '0.00', '5.00', '5.00')
      expect(page.get('.trim-error').text()).toContain('请将播放头移到选中片段内部')
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    },
  )

  it('选中范围外的分割不清空重做分支', async () => {
    const { page, video } = await selectOneToFour()
    video.currentTime = 2
    await clickAction(page, '分割')
    await clickAction(page, '撤销编辑')
    video.currentTime = 0.5
    await clickAction(page, '分割')
    expect(clipLabels(page)).toEqual(['片段1：1.00～4.00秒'])
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)).toEqual(['片段1：1.00～2.00秒', '片段2：2.00～4.00秒'])
  })

  it('裁剪右片段不修改左片段，历史能依次恢复裁剪和分割', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    video.currentTime = 3
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4
    await clickAction(page, '将当前位置设为终点')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：3.00～4.00秒'])
    await clickAction(page, '撤销编辑')
    expectRange(page, '3.00', '5.00', '2.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '2.00', '5.00', '3.00')
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('拖拽期间禁用分割和片段选择，取消草稿不修改片段列表', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 150)
    expect(actionButton(page, '分割').attributes('disabled')).toBeDefined()
    expect(page.findAll('.clip-item').every(item => item.attributes('disabled') !== undefined)).toBe(true)
    await pointer(start, 'pointercancel', 150)
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
  })

  it('切换片段中止接收旧建议，忽略即使网络替身仍返回的迟到响应', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementationOnce((input, currentSignal) => {
      snapshot = input.snapshot
      signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await page.findAll('.clip-item')[1]!.trigger('click')
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot, 0.5, 1.5))
    await flushPromises()
    expectRange(page, '2.00', '5.00', '3.00')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(page.find('.agent-trim-message').exists()).toBe(false)
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('切换片段清除已返回建议，旧按钮回调也不能应用到新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    vi.mocked(requestTrimProposal).mockImplementationOnce(async input => trimReply(input.snapshot, 0.5, 1.5))
    await askTrim(page)
    const oldApply = page.findAll('.agent-trim-actions button').find(item => item.text() === '应用建议')!
    await page.findAll('.clip-item')[1]!.trigger('click')
    await oldApply.trigger('click')
    expectRange(page, '2.00', '5.00', '3.00')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it.each([false, true])('撤销分割移除请求目标后，不展示迟到回复（含工具：%s）', async hasTool => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    let finish!: (value: TrimAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestTrimProposal).mockImplementationOnce((input, currentSignal) => {
      snapshot = input.snapshot
      signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await clickAction(page, '撤销编辑')
    // 撤销不是selectClip，不会自动取消请求；必须由返回后的目标检查挡住。
    expect(signal.aborted).toBe(false)
    const reply = trimReply(snapshot, 2.5, 4)
    finish({ ...reply, message: '旧右片段的迟到回复', proposal: hasTool ? reply.proposal : null })
    await flushPromises()
    expect(page.text()).not.toContain('旧右片段的迟到回复')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(page.text()).not.toContain('正在整理建议')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeTrimResult).not.toHaveBeenCalled()
  })

  it('撤销移除请求目标后，迟到的请求错误也不进入新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await page.findAll('.clip-item')[1]!.trigger('click')
    let reject!: (reason: Error) => void
    vi.mocked(requestTrimProposal).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    await askTrim(page)
    await clickAction(page, '撤销编辑')
    reject(new Error('旧右片段请求失败'))
    await flushPromises()
    expect(page.text()).not.toContain('旧右片段请求失败')
    expectRange(page, '0.00', '5.00', '5.00')
  })
})

// 用真实界面操作准备0～2、3～5两个片段，不直接写组件私有状态。
async function openGapProject() {
  const result = await openEditor()
  result.video.currentTime = 2
  await clickAction(result.page, '分割')
  await result.page.findAll('.clip-item')[1]!.trigger('click')
  result.video.currentTime = 3
  await clickAction(result.page, '将当前位置设为起点')
  return result
}

function expectClipLayout(page: VueWrapper, expected: [number, number][]) {
  const clips = page.findAll('.video-clip')
  expect(clips).toHaveLength(expected.length)
  expected.forEach(([left, width], index) => {
    // 检查时间对应的外层几何；内层视觉缝隙不能变成项目时长。
    const style = (clips[index]!.element as HTMLElement).style
    expect(parseFloat(style.left)).toBeCloseTo(left)
    expect(parseFloat(style.width)).toBeCloseTo(width)
  })
}

describe('成片轴布局、定位与历史一致性', () => {
  it('源区间保留0～2和3～5时，成片为4秒，两片段紧邻且刻度同步', async () => {
    const { page, video } = await openGapProject()
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：3.00～5.00秒'])
    expectClipLayout(page, [[0, 50], [50, 50]])
    expect(page.findAll('.timeline-mark').map(mark => mark.text()))
      .toEqual(['0.0s', '1.0s', '2.0s', '3.0s', '4.0s'])
    expect(page.get('.preview-time').text()).toContain('成片定位： 2.0 / 4.0 秒')
    expect(video.duration).toBe(5)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it.each([
    // 浏览器轴起点100、宽500。每项期望先按4秒成片独立计算。
    [225, 1, 0, 25], [350, 3, 1, 50], [475, 4, 1, 75],
    [0, 0, 0, 0], [700, 5, 1, 100],
  ])('点击浏览器X=%s，定位素材%s秒并同步所选片段', async (x, sourceTime, index, percent) => {
    const { page, video } = await openGapProject()
    const timeline = page.get('.timeline-body')
    vi.spyOn(timeline.element, 'getBoundingClientRect').mockReturnValue({
      left: 100, width: 500,
    } as DOMRect)
    await timeline.trigger('click', { clientX: x })
    expect(video.currentTime).toBeCloseTo(sourceTime)
    expect(page.findAll('.clip-item')[index]!.classes()).toContain('is-selected')
    expect(parseFloat((page.get('.timeline-playhead').element as HTMLElement).style.left))
      .toBeCloseTo(percent)
    expect(requestTrimProposal).not.toHaveBeenCalled()
    expect(getVideoTask).toHaveBeenCalledTimes(1)

    // 点击只定位、不编辑。撤销一次应恢复最后的裁剪，而不是撤销点击。
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
  })

  it('播放头由选中片段的源时间反算；查看范围外素材时隐藏，不伪造位置', async () => {
    const { page, video } = await openGapProject()
    video.currentTime = 4
    await page.get('video').trigger('timeupdate')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('75%')
    expect(page.get('.preview-time').text()).toContain('成片定位： 3.0 / 4.0 秒')
    // 2.5落在已经裁掉的区间，不属于当前片段。
    video.currentTime = 2.5
    await page.get('video').trigger('timeupdate')
    expect(page.find('.timeline-playhead').exists()).toBe(false)
    expect(page.get('.preview-time').text()).toContain('成片定位： — / 4.0 秒')
    video.currentTime = 3
    await page.get('video').trigger('timeupdate')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('50%')
  })

  it('撤销与重做重新派生总时长和片段位置，不恢复一份过期布局', async () => {
    const { page } = await openGapProject()
    await clickAction(page, '撤销编辑')
    expectClipLayout(page, [[0, 40], [40, 60]])
    expect(page.findAll('.timeline-mark')[4]!.text()).toBe('5.0s')
    await clickAction(page, '重做编辑')
    expectClipLayout(page, [[0, 50], [50, 50]])
    expect(page.findAll('.timeline-mark')[4]!.text()).toBe('4.0s')
    await clickAction(page, '撤销编辑')
    await clickAction(page, '撤销编辑')
    expectClipLayout(page, [[0, 100]])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('多片段拖动中固定轴长，只显示草稿；松手重排，且整次手势仅一次历史', async () => {
    const { page } = await openGapProject()
    const { start } = prepareHandles(page)
    // 成片4秒/500px。右片段源起点3，右移62.5px意味着裁去0.5秒。
    await pointer(start, 'pointerdown', 350)
    await pointer(start, 'pointermove', 412.5)
    expectRange(page, '3.50', '5.00', '1.50')
    expect(clipLabels(page)[1]).toBe('片段2：3.00～5.00秒')
    expectClipLayout(page, [[0, 50], [62.5, 37.5]])
    expect(page.findAll('.timeline-mark')[4]!.text()).toBe('4.0s')

    // 第二次move仍从按下点算，不能将前次偏移叠加，或使用变短的草稿轴。
    await pointer(start, 'pointermove', 475)
    expectRange(page, '4.00', '5.00', '1.00')
    await pointer(start, 'pointerup', 475)
    expectClipLayout(page, [[0, 200 / 3], [200 / 3, 100 / 3]])
    expect(page.findAll('.timeline-mark')[4]!.text()).toBe('3.0s')
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)[1]).toBe('片段2：3.00～5.00秒')
    expectClipLayout(page, [[0, 50], [50, 50]])
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)[1]).toBe('片段2：2.00～5.00秒')
  })

  it('多片段取消拖动恢复原布局和位置，不增加历史、不清空已有重做', async () => {
    const { page, video } = await openGapProject()
    // 为取消场景准备一个已有重做分支。
    video.currentTime = 4.5
    await clickAction(page, '将当前位置设为终点')
    await clickAction(page, '撤销编辑')
    video.currentTime = 3.5
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 350)
    await pointer(start, 'pointermove', 475)
    await pointer(start, 'pointercancel', 475)
    expect(video.currentTime).toBe(3.5)
    expectRange(page, '3.00', '5.00', '2.00')
    expectClipLayout(page, [[0, 50], [50, 50]])
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expectRange(page, '3.00', '4.50', '1.50')
    await clickAction(page, '撤销编辑')
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)[1]).toBe('片段2：2.00～5.00秒')
  })
})

// 使用与页面相同的事件入口；仅替代jsdom没有的布局和指针捕获。
function prepareClipReorder(page: VueWrapper, index: number, width = 500) {
  vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({
    left: 100, width,
  } as DOMRect)
  const clip = page.findAll('.video-clip')[index]!
  let captured: number | null = null
  const setPointerCapture = vi.fn<(id: number) => void>(id => { captured = id })
  const hasPointerCapture = vi.fn<(id: number) => boolean>(id => captured === id)
  const releasePointerCapture = vi.fn<(id: number) => void>(id => {
    captured = null
    // 释放捕获会产生事件，不能因此取消刚完成的提交或再提交一次。
    const lost = new Event('lostpointercapture', { bubbles: true })
    Object.defineProperty(lost, 'pointerId', { value: id })
    clip.element.dispatchEvent(lost)
  })
  Object.defineProperties(clip.element, {
    setPointerCapture: { configurable: true, value: setPointerCapture },
    hasPointerCapture: { configurable: true, value: hasPointerCapture },
    releasePointerCapture: { configurable: true, value: releasePointerCapture },
  })
  return { clip, setPointerCapture, releasePointerCapture }
}

async function openThreeClips() {
  const result = await openEditor()
  result.video.currentTime = 2
  await clickAction(result.page, '分割')
  await result.page.findAll('.clip-item')[1]!.trigger('click')
  result.video.currentTime = 3
  await clickAction(result.page, '分割')
  return result
}

const threeClipLabels = ['片段1：0.00～2.00秒', '片段2：2.00～3.00秒', '片段3：3.00～5.00秒']

describe('片段主体排序与统一历史', () => {
  it('前移/后移按钮与拖拽共用历史，新顺序同时驱动布局和点击定位', async () => {
    const { page, video } = await openThreeClips()
    await clickAction(page, '前移')
    expect(clipLabels(page)).toEqual(['片段1：2.00～3.00秒', '片段2：0.00～2.00秒', '片段3：3.00～5.00秒'])
    expectClipLayout(page, [[0, 20], [20, 40], [60, 40]])
    expect(page.findAll('.clip-item')[0]!.classes()).toContain('is-selected')
    expect(actionButton(page, '前移').attributes('disabled')).toBeDefined()
    prepareClipReorder(page, 0)
    await page.get('.timeline-body').trigger('click', { clientX: 200 })
    expect(video.currentTime).toBe(0)
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    expect(page.findAll('.clip-item')[1]!.classes()).toContain('is-selected')
    await clickAction(page, '重做编辑')
    await clickAction(page, '后移')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)[0]).toBe('片段1：2.00～3.00秒')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('重排后按新顺序跳过空白，原文件ended不提前结束，晚到的旧事件不重复切段', async () => {
    const { page, video } = await openThreeClips()
    // A移到最后，播放顺序B(2～3)、C(3～5)、A(0～2)。
    await page.findAll('.clip-item')[0]!.trigger('click')
    await clickAction(page, '后移')
    await clickAction(page, '后移')
    let paused = false
    let ended = false
    Object.defineProperties(video, {
      paused: { configurable: true, get: () => paused },
      ended: { configurable: true, get: () => ended },
    })
    vi.mocked(video.play).mockImplementation(() => {
      paused = false
      ended = false
      return Promise.resolve()
    })
    await clickAction(page, '预览成片')
    expect(video.currentTime).toBe(2)
    video.currentTime = 3.05
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(3)
    expect(page.findAll('.clip-item')[1]!.classes()).toContain('is-selected')
    video.currentTime = 5
    paused = true
    ended = true
    await page.get('video').trigger('pause')
    expect(page.text()).toContain('停止成片预览')
    await page.get('video').trigger('ended')
    expect(video.currentTime).toBe(0)
    expect(video.play).toHaveBeenCalledTimes(3)
    expect(page.findAll('.clip-item')[2]!.classes()).toContain('is-selected')
    // seek/play之后，旧pause/ended才到达；此时媒体已恢复，不应该再次跳段。
    await page.get('video').trigger('pause')
    await page.get('video').trigger('ended')
    expect(page.text()).toContain('停止成片预览')
    expect(video.play).toHaveBeenCalledTimes(3)
    video.currentTime = 2.05
    await page.get('video').trigger('timeupdate')
    expect(video.currentTime).toBe(2)
    expect(page.text()).not.toContain('停止成片预览')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('100%')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('开始排序会停止成片预览，旧play拒绝不能中断后来重新开始的成片预览', async () => {
    const { page, video } = await openThreeClips()
    let rejectOld!: (reason: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, reject) => {
      rejectOld = reject
    }))
    await clickAction(page, '预览成片')
    const { clip } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 150)
    expect(page.text()).not.toContain('停止成片预览')
    expect(cancelAnimationFrame).toHaveBeenCalled()
    await pointer({ element: window }, 'pointercancel', 150)
    await clickAction(page, '预览成片')
    rejectOld(new Error('旧播放已被手势打断'))
    await flushPromises()
    expect(page.text()).toContain('停止成片预览')
    expect(page.text()).not.toContain('成片预览未能继续')
  })

  it('移动时只显示插入线，跨多段松手只提交一次；ID、选择、范围和媒体不变', async () => {
    const uuid = vi.spyOn(crypto, 'randomUUID')
    const { page, video } = await openThreeClips()
    const { clip, releasePointerCapture } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 150)
    await pointer({ element: window }, 'pointermove', 800)
    expect(page.get('.clip-insert-marker').attributes('style')).toContain('100%')
    expect(page.findAll('.video-clip')[0]!.classes()).toContain('is-reordering')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    expectClipLayout(page, [[0, 40], [40, 20], [60, 40]])
    await pointer({ element: window }, 'pointermove', 850)
    await pointer({ element: window }, 'pointerup', 850)
    expect(clipLabels(page)).toEqual(['片段1：2.00～3.00秒', '片段2：3.00～5.00秒', '片段3：0.00～2.00秒'])
    expect(page.findAll('.clip-item')[2]!.classes()).toContain('is-selected')
    expect(page.find('.clip-insert-marker').exists()).toBe(false)
    expect(releasePointerCapture).toHaveBeenCalledTimes(1)
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    expect(page.findAll('.clip-item')[0]!.classes()).toContain('is-selected')
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)[2]).toBe('片段3：0.00～2.00秒')
    expect(uuid).toHaveBeenCalledTimes(3)
    expect(video.duration).toBe(5)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(requestTrimProposal).not.toHaveBeenCalled()
  })

  it('小于5px仍可点击定位；抓住片段边缘不会把光标当中心而提前换位', async () => {
    const { page, video } = await openThreeClips()
    const { clip } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 295)
    await pointer({ element: window }, 'pointerup', 298)
    await clip.trigger('click', { clientX: 298 })
    expect(video.currentTime).toBeCloseTo(1.98)
    expect(clipLabels(page)).toEqual(threeClipLabels)

    await pointer(clip, 'pointerdown', 295)
    await pointer({ element: window }, 'pointermove', 350)
    // 实际片段中心只从成片1秒移动到1.55秒，尚未越过B的中心2.5秒。
    expect(page.find('.clip-insert-marker').exists()).toBe(false)
    await pointer({ element: window }, 'pointermove', 465)
    expect(page.get('.clip-insert-marker').attributes('style')).toContain('60%')
    await pointer({ element: window }, 'pointerup', 465)
    expect(clipLabels(page)).toEqual(['片段1：2.00～3.00秒', '片段2：0.00～2.00秒', '片段3：3.00～5.00秒'])
    // 消费松手补发的click，不再使用它的坐标跳到其他片段。
    await clip.trigger('click', { clientX: 465 })
    expect(video.currentTime).toBeCloseTo(1.98)
    expect(page.findAll('.clip-item')[1]!.classes()).toContain('is-selected')
  })

  it('排序与裁剪、按钮、撤销、播放和AI提交互斥，取消后恢复可用', async () => {
    const { page } = await openThreeClips()
    await page.get('#trim-instruction').setValue('保留2到2.5秒')
    const { clip } = prepareClipReorder(page, 1)
    const { start } = prepareHandles(page)
    await pointer(clip, 'pointerdown', 350)
    expect(page.findAll('.trim-actions button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    expect(page.findAll('.clip-item').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    expect(page.get('#trim-instruction').attributes('disabled')).toBeDefined()
    expect(page.get('video').attributes('controls')).toBeUndefined()
    await page.get('.agent-trim-form').trigger('submit')
    expect(requestTrimProposal).not.toHaveBeenCalled()
    await pointer(start, 'pointerdown', 350)
    expect(page.text()).not.toContain('松手确认')
    await pointer({ element: window }, 'pointercancel', 350)
    expect(actionButton(page, '前移').attributes('disabled')).toBeUndefined()
    expect(page.get('video').attributes('controls')).toBeDefined()
  })

  it.each(['原位', 'Escape', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'scroll'])(
    '%s不修改正式顺序、不新增历史或清空重做分支', async reason => {
      const { page, video } = await openThreeClips()
      video.currentTime = 2.8
      await clickAction(page, '将当前位置设为终点')
      await clickAction(page, '撤销编辑')
      const { clip, releasePointerCapture } = prepareClipReorder(page, 1)
      await pointer(clip, 'pointerdown', 350)
      await pointer({ element: window }, 'pointermove', 800)
      if (reason === '原位') await pointer({ element: window }, 'pointerup', 350)
      else if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'lostpointercapture') await pointer(clip, reason, 800)
      else if (reason === 'pointercancel') await pointer({ element: window }, reason, 800)
      else window.dispatchEvent(new Event(reason))
      await flushPromises()
      expect(clipLabels(page)).toEqual(threeClipLabels)
      expect(page.find('.clip-insert-marker').exists()).toBe(false)
      expect(releasePointerCapture).toHaveBeenCalledTimes(1)
      expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
      await pointer({ element: window }, 'pointerup', 800)
      await clickAction(page, '重做编辑')
      expectRange(page, '2.00', '2.80', '0.80')
    },
  )

  it.each(['元数据', '媒体错误', '切任务', '卸载'])(
    '%s会取消排序并释放窗口监听和指针捕获', async reason => {
      const { page } = await openThreeClips()
      const { clip, releasePointerCapture } = prepareClipReorder(page, 0)
      await pointer(clip, 'pointerdown', 150)
      await pointer({ element: window }, 'pointermove', 800)
      expect(page.find('.clip-insert-marker').exists()).toBe(true)
      const remove = vi.spyOn(window, 'removeEventListener')
      if (reason === '元数据') await page.get('video').trigger('loadedmetadata')
      else if (reason === '媒体错误') await page.get('video').trigger('error')
      else if (reason === '切任务') { routeState.current!.params.taskId = 'task-2'; await flushPromises() }
      else { page.unmount(); wrapper = undefined }
      expect(releasePointerCapture).toHaveBeenCalledTimes(1)
      expect(remove).toHaveBeenCalledWith('pointermove', expect.any(Function))
      expect(remove).toHaveBeenCalledWith('scroll', expect.any(Function), true)
      await pointer({ element: window }, 'pointerup', 800)
      expect(page.exists() && page.find('.clip-insert-marker').exists()).toBe(false)
    },
  )

  it('忽略其他指针；捕获失败可重试，错误提示随成功开始清除', async () => {
    const { page } = await openThreeClips()
    const { clip, setPointerCapture } = prepareClipReorder(page, 0)
    setPointerCapture.mockImplementationOnce(() => { throw new Error('pointer ended') })
    await pointer(clip, 'pointerdown', 150)
    expect(page.text()).toContain('未能开始排序')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    await pointer(clip, 'pointerdown', 150)
    expect(page.text()).not.toContain('未能开始排序')
    await pointer({ element: window }, 'pointermove', 800, { pointerId: 2 })
    await pointer({ element: window }, 'pointerup', 800, { pointerId: 2 })
    expect(page.find('.clip-insert-marker').exists()).toBe(false)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await pointer({ element: window }, 'pointerup', 800)
    expect(clipLabels(page)[2]).toBe('片段3：0.00～2.00秒')
  })

  it('裁剪手柄事件不会冒泡启动排序', async () => {
    const { page } = await openThreeClips()
    const { setPointerCapture } = prepareClipReorder(page, 1)
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 300)
    await pointer(start, 'pointermove', 320)
    expect(setPointerCapture).not.toHaveBeenCalled()
    expect(page.find('.clip-insert-marker').exists()).toBe(false)
    expect(page.text()).toContain('松手确认')
    await pointer(start, 'pointercancel', 320)
  })

  it.each([{ button: 2 }, { isPrimary: false }])('排序忽略非主指针或右键：%o', async extra => {
    const { page } = await openThreeClips()
    const { clip, setPointerCapture } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 150, extra)
    expect(setPointerCapture).not.toHaveBeenCalled()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
  })

  it('无有效宽度时不捕获指针、不留下交互锁', async () => {
    const { page } = await openThreeClips()
    const { clip, setPointerCapture } = prepareClipReorder(page, 0, 0)
    await pointer(clip, 'pointerdown', 150)
    expect(setPointerCapture).not.toHaveBeenCalled()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
  })

  it('只有一个片段时不启动排序，正常点击仍能定位', async () => {
    const { page, video } = await openEditor()
    const { clip, setPointerCapture } = prepareClipReorder(page, 0)
    await pointer(clip, 'pointerdown', 150)
    await pointer({ element: window }, 'pointerup', 300)
    await clip.trigger('click', { clientX: 300 })
    expect(setPointerCapture).not.toHaveBeenCalled()
    expect(video.currentTime).toBe(2)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
})

describe('编辑器裁剪范围选择', () => {
  it('媒体尚未就绪时不提供裁剪按钮', async () => {
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.find('.trim-actions').exists()).toBe(false)
    expect(wrapper.get('.property-panel').text()).toContain('视频就绪后')
  })

  it('使用保存资产与真实媒体时长初始化完整范围', async () => {
    const { page } = await openEditor(6)
    expect(getVideoTask).toHaveBeenCalledWith('task-1')
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expectRange(page, '0.00', '6.00', '6.00')
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
  })

  it('设置起终点后暂停视频，并正确更新片段位置和宽度', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4
    await clickAction(page, '将当前位置设为终点')

    expectRange(page, '1.00', '4.00', '3.00')
    expect(video.pause).toHaveBeenCalledTimes(2)
    const style = page.get('.video-clip').attributes('style')
    expect(style).toContain('left: 0%')
    expect(style).toContain('width: 100%')
    expect(page.findAll('.timeline-mark').map(mark => mark.text()))
      .toEqual(['0.0s', '0.8s', '1.5s', '2.3s', '3.0s'])
    expect(video.duration).toBe(5)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('终点不晚于起点时提示错误并保留原范围', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toBe('起点必须早于终点')
    expectRange(page, '2.00', '5.00', '3.00')
  })

  it('起点等于终点时拒绝零长度片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 5
    await clickAction(page, '将当前位置设为起点')
    expect(page.get('.trim-error').text()).toBe('起点必须早于终点')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it.each([
    ['将当前位置设为起点', -1],
    ['将当前位置设为终点', 6],
  ])('拒绝超出原视频的范围：%s %s', async (label, time) => {
    const { page, video } = await openEditor()
    video.currentTime = time
    await clickAction(page, label)
    expect(page.get('.trim-error').text()).toBe('裁剪范围不能超出原视频')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it.each([NaN, Infinity])('拒绝非有限时间：%s', async (time) => {
    const { page, video } = await openEditor()
    video.currentTime = time
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toBe('裁剪时间无效')
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('拒绝不足0.1秒的片段，但允许有浮点误差的恰好0.1秒', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 4
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 4.05
    await clickAction(page, '将当前位置设为终点')
    expect(page.get('.trim-error').text()).toContain('不能少于 0.1 秒')
    expectRange(page, '4.00', '5.00', '1.00')

    video.currentTime = 4.1
    await clickAction(page, '将当前位置设为终点')
    expect(page.find('.trim-error').exists()).toBe(false)
    expectRange(page, '4.00', '4.10', '0.10')
  })

  it('恢复完整范围同时清除错误，不重新请求任务', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为终点')
    await clickAction(page, '恢复完整范围')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.find('.trim-error').exists()).toBe(false)
    expect(page.get('.video-clip').attributes('style')).toContain('width: 100%')
    expect(getVideoTask).toHaveBeenCalledTimes(1)
  })

  it('允许不足0.1秒的原片完整保留', async () => {
    const { page } = await openEditor(0.05)
    await clickAction(page, '恢复完整范围')
    expectRange(page, '0.00', '0.05', '0.05')
    expect(page.find('.trim-error').exists()).toBe(false)
  })
})
