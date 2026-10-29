import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { getVideoTask } from '@/shared/api/videoTasks'
import EditorPage from '../EditorPage.vue'
import { requestEditorProposal, summarizeEditorResult, type EditorSnapshot, type EditorAgentReply } from '@/shared/api/editorAgent'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { getEditorProject, getEditorProjectList, saveEditorProject, type EditorProject } from '@/shared/api/editorProjects'
import { uploadEditorVideo, uploadEditorAudio } from '@/shared/api/assets'
import BackgroundAudio from '../BackgroundAudio.vue'
import TimelineThumbnails from '../TimelineThumbnails.vue'
import ProjectExport from '../ProjectExport.vue'
import AssetPicker from '../AssetPicker.vue'
import { readAssetDuration } from '../assetMetadata'

// 缩略图有自己的媒体节点与单元测试；本文件只模拟正式播放器事件。
vi.mock('../AssetThumbnail.vue', () => ({ default: { template: '<div class="asset-thumbnail-stub"></div>' } }))
vi.mock('../AssetPicker.vue', () => ({ default: { props: ['existingIds', 'adding', 'error'], emits: ['select', 'close'], template: '<div class="asset-picker-stub"></div>' } }))
vi.mock('../TimelineThumbnails.vue', () => ({ default: { props: ['assetId', 'sourceStart', 'sourceEnd'], template: '<div class="timeline-thumbnails-stub"></div>' } }))

// 只在自动化测试中替代网络与路由，不调用真实付费服务。
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn<typeof getVideoTask>() }))
vi.mock('../assetMetadata', () => ({ readAssetDuration: vi.fn<typeof readAssetDuration>() }))
vi.mock('@/shared/api/editorProjects', async original => ({
  ...await original<typeof import('@/shared/api/editorProjects')>(),
  getEditorProject: vi.fn<typeof getEditorProject>(), getEditorProjectList: vi.fn<typeof getEditorProjectList>(), saveEditorProject: vi.fn<typeof saveEditorProject>(),
}))
vi.mock('@/shared/api/assets', async original => ({
  ...await original<typeof import('@/shared/api/assets')>(), uploadEditorVideo: vi.fn<typeof uploadEditorVideo>(), uploadEditorAudio: vi.fn<typeof uploadEditorAudio>(),
}))
vi.mock('@/shared/api/editorAgent', async importOriginal => ({
  ...await importOriginal<typeof import('@/shared/api/editorAgent')>(),
  requestEditorProposal: vi.fn<typeof requestEditorProposal>(), summarizeEditorResult: vi.fn<typeof summarizeEditorResult>(),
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
  setActivePinia(createPinia())
  routeState.current = reactive({ params: { taskId: 'task-1' } })
  vi.mocked(getEditorProject).mockReset()
  vi.mocked(getEditorProjectList).mockReset().mockResolvedValue([])
  vi.mocked(saveEditorProject).mockReset()
  vi.mocked(uploadEditorVideo).mockReset().mockResolvedValue({ id: 'uploaded-asset' })
  vi.mocked(uploadEditorAudio).mockReset().mockResolvedValue({ id: 'music-1' })
  vi.mocked(readAssetDuration).mockReset().mockResolvedValue(8)
  routeState.replace.mockReset().mockImplementation(async (to: { params: { projectId: string } }) => {
    routeState.current!.params = to.params
  })
  vi.mocked(requestEditorProposal).mockReset()
  vi.mocked(summarizeEditorResult).mockReset().mockResolvedValue('编辑器报告已应用本次裁剪，可以撤销。')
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
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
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

describe('从资产库加入已有视频', () => {
  const libraryVideo = { id: 'library-b', name: '小狗.mp4', type: 'video' as const, mimeType: 'video/mp4', ratio: '16:9', duration: 99, createdAt: '2026-10-29' }
  async function metadata(page: VueWrapper, duration = 5) {
    Object.defineProperty(page.get('video').element, 'duration', { configurable: true, value: duration })
    await page.get('video').trigger('loadedmetadata')
    await flushPromises()
  }
  async function picker(page: VueWrapper) {
    await page.get('.choose-library-video').trigger('click')
    return page.findComponent(AssetPicker)
  }
  it('按真实时长追加素材与片段，一次撤销/重做，原范围保持', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1; await clickAction(page, '将当前位置设为起点')
    const dialog = await picker(page)
    expect(dialog.props('existingIds')).toEqual(['asset-1'])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    dialog.vm.$emit('select', libraryVideo); await flushPromises(); await metadata(page, 8)
    expect(readAssetDuration).toHaveBeenCalledWith('library-b', expect.any(AbortSignal))
    expect(page.findAll('.project-assets li')).toHaveLength(2)
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒', '片段2：0.00～8.00秒'])
    expect(page.findComponent(AssetPicker).exists()).toBe(false)
    await clickAction(page, '撤销编辑'); await metadata(page)
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
    await clickAction(page, '重做编辑'); await metadata(page, 8)
    expect(clipLabels(page)).toHaveLength(2)
    expect(uploadEditorVideo).not.toHaveBeenCalled()
  })
  it('空项目的第一份资产也作为一次编辑，元数据到达不清除历史', async () => {
    routeState.current!.params = {}
    wrapper = mount(EditorPage); await flushPromises()
    const dialog = await picker(wrapper)
    dialog.vm.$emit('select', libraryVideo); await flushPromises(); await metadata(wrapper, 8)
    expect(clipLabels(wrapper)).toEqual(['片段1：0.00～8.00秒'])
    await clickAction(wrapper, '撤销编辑')
    expect(wrapper.findAll('.project-assets li')).toHaveLength(0)
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
    expect(wrapper.find('video').exists()).toBe(false)
    await clickAction(wrapper, '重做编辑'); await metadata(wrapper, 8)
    expect(clipLabels(wrapper)).toHaveLength(1)
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(uploadEditorVideo).not.toHaveBeenCalled()
  })
  it('读取失败不改变工程、历史与重做；已有素材也不重复插入', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1; await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '撤销编辑')
    vi.mocked(readAssetDuration).mockRejectedValueOnce(new Error('素材文件不可读'))
    const dialog = await picker(page)
    dialog.vm.$emit('select', libraryVideo); await flushPromises()
    expect(dialog.props('error')).toBe('素材文件不可读')
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    expect(clipLabels(page)).toHaveLength(1)
    dialog.vm.$emit('select', { ...libraryVideo, id: 'asset-1' }); await flushPromises()
    expect(dialog.props('error')).toContain('已在当前项目')
    expect(readAssetDuration).toHaveBeenCalledOnce()
    dialog.vm.$emit('close'); await flushPromises()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expectRange(page, '1.00', '5.00', '4.00')
  })
  it('取消后重新打开，旧读取晚回不能加入素材或清掉新读取状态', async () => {
    const { page } = await openEditor()
    let oldFinish!: (duration: number) => void, newFinish!: (duration: number) => void
    let oldSignal!: AbortSignal
    vi.mocked(readAssetDuration).mockImplementationOnce((_id, signal) => {
      oldSignal = signal; return new Promise(resolve => { oldFinish = resolve })
    }).mockImplementationOnce(() => new Promise(resolve => { newFinish = resolve }))
    const oldDialog = await picker(page)
    oldDialog.vm.$emit('select', libraryVideo); await flushPromises()
    expect(oldDialog.props('adding')).toBe(true)
    oldDialog.vm.$emit('close'); await flushPromises()
    expect(oldSignal.aborted).toBe(true)
    const newDialog = await picker(page)
    newDialog.vm.$emit('select', { ...libraryVideo, id: 'library-c' }); await flushPromises()
    oldFinish(8); await flushPromises()
    expect(newDialog.props('adding')).toBe(true)
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    newFinish(6); await flushPromises(); await metadata(page, 6)
    expect(page.get('video').attributes('src')).toBe('/api/assets/library-c/file')
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒', '片段2：0.00～6.00秒'])
  })
  it('切项目会关闭窗口并取消读取，旧结果不能写进新项目', async () => {
    const { page } = await openEditor()
    let finish!: (duration: number) => void, signal!: AbortSignal
    vi.mocked(readAssetDuration).mockImplementationOnce((_id, value) => { signal = value; return new Promise(resolve => { finish = resolve }) })
    const dialog = await picker(page)
    dialog.vm.$emit('select', libraryVideo); await flushPromises()
    routeState.current!.params = {}; await flushPromises()
    expect(signal.aborted).toBe(true)
    expect(page.findComponent(AssetPicker).exists()).toBe(false)
    finish(8); await flushPromises()
    expect(page.findAll('.project-assets li')).toHaveLength(0)
    expect(page.findAll('.video-clip')).toHaveLength(0)
  })
  it('关闭未选择的窗口不改内容或历史，Space不能穿过窗口播放', async () => {
    const { page, video } = await openEditor()
    const dialog = await picker(page)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true }))
    await flushPromises()
    expect(video.play).not.toHaveBeenCalled()
    dialog.vm.$emit('close'); await flushPromises()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(clipLabels(page)).toHaveLength(1)
    expect(readAssetDuration).not.toHaveBeenCalled()
  })
  it.each(['assets', 'clips'])('项目达到%s容量时，不能继续打开加入入口', async kind => {
    routeState.current!.params = { projectId: 'capacity' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'capacity', name: '容量', version: 1, snapshot: {
      assetId: 'a', assets: Array.from({ length: kind === 'assets' ? 10 : 1 }, (_, index) => ({ id: index ? `a-${index}` : 'a', name: '视频', duration: 5 })),
      clips: Array.from({ length: kind === 'clips' ? 200 : 1 }, (_, index) => ({ id: `c-${index}`, assetId: 'a', sourceStart: 0, sourceEnd: 1 })),
      selectedClipId: 'c-0',
    } })
    const { page } = await openEditor()
    expect(page.get('.choose-library-video').attributes('disabled')).toBeDefined()
    expect(page.findComponent(AssetPicker).exists()).toBe(false)
  })
  it('离开编辑器取消元数据读取，不让旧完成结果再提交', async () => {
    const { page } = await openEditor()
    let finish!: (duration: number) => void, signal!: AbortSignal
    vi.mocked(readAssetDuration).mockImplementationOnce((_id, current) => { signal = current; return new Promise(resolve => { finish = resolve }) })
    const dialog = await picker(page)
    dialog.vm.$emit('select', libraryVideo); await flushPromises()
    page.unmount()
    expect(signal.aborted).toBe(true)
    finish(8); await flushPromises()
    expect(saveEditorProject).not.toHaveBeenCalled()
    wrapper = undefined
  })
})

describe('Space播放与时间线右键菜单', () => {
  function space(target: EventTarget = window, options: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true, ...options })
    target.dispatchEvent(event)
    return event
  }
  async function menuAction(page: VueWrapper, label: string) {
    await page.get('.timeline-context-menu').findAll('button').find(b => b.text() === label)!.trigger('click')
    await flushPromises()
  }
  async function openTracks() {
    routeState.current!.params = { projectId: 'menu-project' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'menu-project', name: '右键工程', version: 1, snapshot: {
      assetId: 'asset-1', clips: [{ id: 'v', assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'v',
      subtitles: [{ id: 's', text: '字幕', start: 0, end: 4, fontSize: 36, color: '#ffffff' }],
      audioClips: [{ id: 'a', assetId: 'music-1', name: '背景音乐', duration: 5, start: 0, sourceStart: 0, sourceEnd: 5, volume: 1 }],
    } })
    return openEditor()
  }
  it('Space复用成片播放/暂停，从最新视频位置续播，播放不增加历史', async () => {
    const { page, video } = await openEditor()
    Object.defineProperties(video, { readyState: { configurable: true, value: 4 }, seeking: { configurable: true, value: false } })
    video.currentTime = 1.25
    expect(space().defaultPrevented).toBe(true)
    await flushPromises()
    expect(video.play).toHaveBeenCalledOnce()
    expect(video.currentTime).toBe(1.25)
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('暂停预览')
    expect(space(window, { repeat: true }).defaultPrevented).toBe(true)
    await flushPromises()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('暂停预览')
    space(); await flushPromises()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('播放成片')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it.each(['input', 'textarea', 'select', 'contenteditable'])('在%s输入和选择时保留原生Space', async tag => {
    const { page, video } = await openEditor()
    document.body.append(page.element)
    const target = document.createElement(tag === 'contenteditable' ? 'div' : tag)
    if (tag === 'contenteditable') target.setAttribute('contenteditable', 'true')
    page.element.append(target)
    expect(space(target).defaultPrevented).toBe(false)
    await flushPromises()
    expect(video.play).not.toHaveBeenCalled()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('播放成片')
  })
  it('修饰键/输入法组合不处理，导出期间和卸载后不响应Space', async () => {
    const { page, video } = await openEditor()
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { isComposing: true }]) {
      expect(space(window, options).defaultPrevented).toBe(false)
    }
    await page.get('.export-button').trigger('click')
    expect(space().defaultPrevented).toBe(false)
    expect(video.play).not.toHaveBeenCalled()
    page.unmount(); wrapper = undefined
    expect(space().defaultPrevented).toBe(false)
    expect(video.play).not.toHaveBeenCalled()
  })
  it('视频右键阻止默认菜单，按播放头分割，一次撤销恢复整段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 700, clientY: 500 })
    page.get('.video-clip').element.dispatchEvent(event); await flushPromises()
    expect(event.defaultPrevented).toBe(true)
    expect(page.get('.timeline-context-menu p').text()).toBe('视频片段')
    expect(video.currentTime).toBe(2)
    await menuAction(page, '在播放头处分割')
    expect(page.find('.timeline-context-menu').exists()).toBe(false)
    expect(page.findAll('.video-clip')).toHaveLength(2)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.video-clip')).toHaveLength(1)
  })
  it('连播时右键当前片段先暂停，避免自动切换后菜单删错片段；卸载释放Space', async () => {
    const { page, video } = await openEditor()
    Object.defineProperties(video, { readyState: { configurable: true, value: 4 }, seeking: { configurable: true, value: false } })
    space(); await flushPromises()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('暂停预览')
    await page.get('.video-clip').trigger('contextmenu'); await flushPromises()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('播放成片')
    expect(page.find('.timeline-context-menu').exists()).toBe(true)
    const playCount = vi.mocked(video.play).mock.calls.length
    page.unmount(); wrapper = undefined
    expect(space().defaultPrevented).toBe(false)
    expect(video.play).toHaveBeenCalledTimes(playCount)
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  })
  it('右键另一视频片段先选中它，删除正确对象，可从菜单撤销和重做', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2; await clickAction(page, '分割')
    await page.findAll('.video-clip')[1]!.trigger('contextmenu')
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    await menuAction(page, '删除片段')
    expect(page.findAll('.video-clip')).toHaveLength(1)
    expectRange(page, '0.00', '2.00', '2.00')
    await page.get('.timeline-ruler').trigger('contextmenu'); await menuAction(page, '撤销编辑')
    expect(page.findAll('.video-clip')).toHaveLength(2)
    await page.get('.timeline-ruler').trigger('contextmenu'); await menuAction(page, '重做编辑')
    expect(page.findAll('.video-clip')).toHaveLength(1)
  })
  it.each(['subtitle', 'audio'] as const)('右键%s只操作该轨道，选择不seek；删除与分割共用历史', async kind => {
    const { page, video } = await openTracks()
    video.currentTime = 2
    await page.get(`.${kind}-clip`).trigger('contextmenu')
    expect(page.get(`.${kind}-clip`).classes()).toContain('is-selected')
    expect(video.currentTime).toBe(2)
    await menuAction(page, '在播放头处分割')
    expect(page.findAll(`.${kind}-clip`)).toHaveLength(2)
    expect(page.findAll('.video-clip')).toHaveLength(1)
    await clickAction(page, '撤销编辑')
    expect(page.findAll(`.${kind}-clip`)).toHaveLength(1)
    await page.get(`.${kind}-clip`).trigger('contextmenu')
    await menuAction(page, kind === 'subtitle' ? '删除字幕' : '删除音频')
    expect(page.findAll(`.${kind}-clip`)).toHaveLength(0)
    expect(page.findAll('.video-clip')).toHaveLength(1)
    await clickAction(page, '撤销编辑')
    expect(page.findAll(`.${kind}-clip`)).toHaveLength(1)
  })
  it('空白处没有误删/分割入口，可添加字幕；打开关闭菜单不标脏或产生历史', async () => {
    const { page } = await openTracks()
    await page.get('.timeline-ruler').trigger('contextmenu')
    const menu = page.get('.timeline-context-menu')
    expect(menu.text()).not.toContain('删除')
    expect(menu.text()).not.toContain('分割')
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); await flushPromises()
    expect(page.find('.timeline-context-menu').exists()).toBe(false)
    expect(page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    const native = new MouseEvent('contextmenu', { bubbles: true, cancelable: true })
    page.get('.editor-header').element.dispatchEvent(native)
    expect(native.defaultPrevented).toBe(false)
    await page.get('.timeline-ruler').trigger('contextmenu'); await menuAction(page, '添加字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
  })
  it.each(['pointerdown', 'scroll', 'resize', 'blur'] as const)('%s关闭菜单，窗口边缘按真实尺寸收回', async type => {
    const { page } = await openEditor()
    const original = HTMLElement.prototype.getBoundingClientRect
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('timeline-context-menu') ? { width: 196, height: 200 } as DOMRect : original.call(this)
    })
    await page.get('.timeline-ruler').trigger('contextmenu', { clientX: 10000, clientY: 10000 })
    await flushPromises()
    expect(page.get('.timeline-context-menu').attributes('style')).toContain(`left: ${window.innerWidth - 204}px`)
    expect(page.get('.timeline-context-menu').attributes('style')).toContain(`top: ${window.innerHeight - 208}px`)
    if (type === 'pointerdown') document.body.dispatchEvent(new Event(type, { bubbles: true }))
    else window.dispatchEvent(new Event(type))
    await flushPromises()
    expect(page.find('.timeline-context-menu').exists()).toBe(false)
  })
})

describe('时间线缩略图与编辑状态隔离', () => {
  it('传正式源范围；草稿、取消和缩放不改变取帧参数，提交/撤销才更新', async () => {
    const { page, video } = await openEditor()
    const thumbnails = () => page.findComponent(TimelineThumbnails).props()
    expect(thumbnails()).toEqual({ assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 })
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    await pointer(start, 'pointermove', 200)
    expect(thumbnails().sourceStart).toBe(0)
    await pointer(start, 'pointercancel', 200)
    await page.get('.timeline-zoom-input').setValue('1')
    expect(thumbnails()).toEqual({ assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 })
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    expect(thumbnails().sourceStart).toBe(1)
    await clickAction(page, '撤销编辑')
    expect(thumbnails().sourceStart).toBe(0)
  })
  it('分割两段各自取源范围，不以成片起点代替右段源入点', async () => {
    const { page, video } = await selectOneToFour()
    video.currentTime = 2
    await clickAction(page, '分割')
    expect(page.findAllComponents(TimelineThumbnails).map(c => c.props())).toEqual([
      { assetId: 'asset-1', sourceStart: 1, sourceEnd: 2 },
      { assetId: 'asset-1', sourceStart: 2, sourceEnd: 4 },
    ])
    expect(page.findAll('.video-clip')).toHaveLength(2)
    await clickAction(page, '撤销编辑')
    expect(page.findAllComponents(TimelineThumbnails)).toHaveLength(1)
  })
})

describe('视频片段原声音量', () => {
  it('旧工程缺省100%与显式100%内容等价，调低再改回不误标未保存', async () => {
    routeState.current!.params = { projectId: 'legacy-volume' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'legacy-volume', name: '旧工程', version: 1, snapshot: {
      assetId: 'asset-1', clips: [{ id: 'v', assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'v',
    } })
    const { page } = await openEditor()
    await page.get('.video-volume').setValue('35'); expect(page.get('.save-status').text()).toBe('未保存')
    await page.get('.video-volume').setValue('100'); expect(page.get('.save-status').text()).toBe('已保存')
    await clickAction(page, '撤销编辑'); expect(page.get('.video-volume').element).toHaveProperty('value', '35')
    expect(page.get('.save-status').text()).toBe('未保存')
  })
  it('旧工程默认100%，静音/恢复各一次历史，预览/保存/恢复均保留0', async () => {
    const { page, video } = await openEditor()
    expect(page.get('.video-volume').element).toHaveProperty('value', '100')
    expect(video.volume).toBe(1)
    await page.get('.video-volume').setValue('35')
    expect(video.volume).toBe(.35)
    await page.get('.video-mute').trigger('click')
    expect(video.volume).toBe(0)
    expect(page.get('.video-mute').text()).toBe('恢复原声100%')
    await clickAction(page, '撤销编辑'); expect(video.volume).toBe(.35)
    await clickAction(page, '重做编辑'); expect(video.volume).toBe(0)
    vi.mocked(saveEditorProject).mockImplementationOnce(async body => ({ id: 'volume', version: 1, ...body }))
    await page.get('.save-button').trigger('click'); await flushPromises()
    const body = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(body.snapshot.clips[0]!.volume).toBe(0)
    page.unmount(); routeState.current!.params = { projectId: 'volume' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'volume', version: 1, ...body })
    const restored = await openEditor()
    expect(restored.video.volume).toBe(0)
    expect(restored.page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(restored.page, '撤销编辑').attributes('disabled')).toBeDefined()
    await restored.page.get('.video-mute').trigger('click'); expect(restored.video.volume).toBe(1)
    await clickAction(restored.page, '撤销编辑'); expect(restored.video.volume).toBe(0)
  })
  it.each(['', '-1', '101'])('输入%s无效，不改音量、不清空重做', async value => {
    const { page, video } = await openEditor()
    await page.get('.video-volume').setValue('35'); await clickAction(page, '撤销编辑')
    await page.get('.video-volume').setValue(value)
    expect(video.volume).toBe(1)
    expect(page.get('.video-volume').element).toHaveProperty('value', '100')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
  })
  it('无变化不记历史；分割继承音量，同素材片段独立修改、重排与撤销保持音量', async () => {
    const { page, video } = await openEditor()
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 500 } as DOMRect)
    await page.get('.video-volume').setValue('100')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await page.get('.video-volume').setValue('35')
    video.currentTime = 2; await clickAction(page, '分割')
    await page.findAll('.video-clip')[0]!.trigger('click', { clientX: 200 })
    expect(video.volume).toBe(.35)
    await page.findAll('.video-clip')[1]!.trigger('click', { clientX: 450 })
    expect(video.volume).toBe(.35)
    await page.get('.video-mute').trigger('click'); expect(video.volume).toBe(0)
    await page.findAll('.video-clip')[0]!.trigger('click', { clientX: 200 }); expect(video.volume).toBe(.35)
    await page.findAll('.video-clip')[1]!.trigger('click', { clientX: 450 })
    await clickAction(page, '前移'); expect(video.volume).toBe(0)
    await clickAction(page, '撤销编辑'); expect(video.volume).toBe(0)
    await page.get('.export-button').trigger('click')
    expect(page.getComponent(ProjectExport).props('snapshot').clips.map(c => c.volume)).toEqual([.35, 0])
  })
})

describe('最小背景音乐轨', () => {
  const music = () => ({ assetId: 'music-1', name: '背景音乐.wav', duration: 8, volume: .8 })
  const saved = (): EditorProject => ({ id: 'music-project', name: '音乐工程', version: 1, snapshot: {
    assetId: 'asset-1', clips: [{ id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 5 }],
    selectedClipId: 'clip-1', subtitles: [], backgroundAudio: music(),
  } })
  async function openWithMusic(project = saved()) {
    routeState.current!.params = { projectId: project.id }
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    return openEditor()
  }
  async function upload(page: VueWrapper) {
    const input = page.get('.upload-audio input')
    Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['audio'], '我的配乐.wav', { type: 'audio/wav' })] })
    await input.trigger('change')
    await flushPromises()
  }
  function longProject(): EditorProject {
    const project = saved()
    project.snapshot.clips[0] = { id: 'clip-1', assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 }
    project.snapshot.backgroundAudio = { ...music(), duration: 300 }
    return project
  }
  function audioHandle(page: VueWrapper, selector = '.audio-handle-end', width = 600) {
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width } as DOMRect)
    const handle = page.get(selector)
    let captured = false
    Object.defineProperties(handle.element, {
      setPointerCapture: { configurable: true, value: () => { captured = true } },
      hasPointerCapture: { configurable: true, value: () => captured },
      releasePointerCapture: { configurable: true, value: () => { captured = false } },
    })
    return handle
  }
  function pieces() {
    return [
      { ...music(), id: 'audio-a', start: 1, sourceStart: 2, sourceEnd: 4 },
      { ...music(), id: 'audio-b', start: 5, sourceStart: 5, sourceEnd: 8, volume: .3 },
    ]
  }
  function splitProject(): EditorProject {
    const project = saved()
    project.snapshot.audioClips = pieces()
    delete project.snapshot.backgroundAudio
    return project
  }
  it('在纯音频区域分割保留播放头，全部删除并保存重开不复活旧音乐', async () => {
    const { page } = await openWithMusic(longProject())
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 460 }) // 成片180秒，视频仅5秒。
    await page.get('.audio-clip').trigger('click')
    await clickAction(page, '分割音频')
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(180)
    expect(page.findComponent(BackgroundAudio).props('clips').map(a => [a.start, a.sourceStart, a.sourceEnd])).toEqual([[0, 0, 180], [180, 180, 300]])
    await page.get('.audio-volume').setValue('25')
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(180)
    await page.get('.delete-audio').trigger('click')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.start).toBe(180)
    await page.get('.audio-clip').trigger('click')
    await page.get('.delete-audio').trigger('click')
    expect(page.findComponent(BackgroundAudio).exists()).toBe(false)
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'music-project', version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(submitted.snapshot.audioClips).toEqual([])
    expect(submitted.snapshot).not.toHaveProperty('backgroundAudio')
    page.unmount()
    const { page: restored } = await openWithMusic({ id: 'music-project', version: 2, ...submitted })
    expect(restored.findComponent(BackgroundAudio).exists()).toBe(false)
    expect(restored.findAll('.audio-clip')).toHaveLength(0)
  })
  it('音频拖动时分割入口禁用，取消不提交；取消后可正常分割', async () => {
    const { page, video } = await openWithMusic()
    await page.get('.audio-clip').trigger('click')
    video.currentTime = 3
    await page.get('.preview-video').trigger('timeupdate')
    const handle = audioHandle(page)
    await pointer(handle, 'pointerdown', 600)
    await pointer({ element: window }, 'pointermove', 500)
    expect(actionButton(page, '分割音频').attributes('disabled')).toBeDefined()
    await clickAction(page, '分割音频')
    expect(page.findAll('.audio-clip')).toHaveLength(1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    await clickAction(page, '分割音频')
    expect(page.findAll('.audio-clip')).toHaveLength(2)
    await clickAction(page, '撤销编辑')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('非零成片位置及素材入点的分割：复用资产、保留左ID、一次历史、保存后恢复两段', async () => {
    const project = saved()
    project.snapshot.backgroundAudio = { ...music(), start: 1, sourceStart: 2, sourceEnd: 7 }
    const { page, video } = await openWithMusic(project)
    await page.get('.audio-clip').trigger('click')
    const media = page.get('.background-audio').element
    video.currentTime = 3.5 // 视频入点1，最新成片位置2.5；不等待timeupdate。
    await clickAction(page, '分割音频')
    const clips = page.findComponent(BackgroundAudio).props('clips')
    expect(clips).toHaveLength(2)
    expect(clips[0]).toMatchObject({ id: 'legacy-audio-music-1', assetId: 'music-1', start: 1, sourceStart: 2, sourceEnd: 3.5, volume: .8 })
    expect(clips[1]).toMatchObject({ assetId: 'music-1', start: 2.5, sourceStart: 3.5, sourceEnd: 7, volume: .8 })
    expect(clips[1]!.id).not.toBe(clips[0]!.id)
    expect(page.get('.background-audio').element).toBe(media) // 分割不重载原音乐。
    expect(page.get('.audio-source-end').element).toHaveProperty('value', '3.50')
    expect(page.findComponent(BackgroundAudio).props('projectDuration')).toBe(6)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.audio-clip')).toHaveLength(1)
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual(clips)
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: project.id, version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(submitted.snapshot.audioClips).toEqual(clips)
    expect(submitted.snapshot).not.toHaveProperty('backgroundAudio')
    page.unmount()
    const { page: restored } = await openWithMusic({ id: project.id, version: 2, ...submitted })
    expect(restored.findAll('.audio-clip')).toHaveLength(2)
    expect(restored.findComponent(BackgroundAudio).props('clips')).toEqual(clips)
    expect(restored.get('.project-toolbar').text()).toContain('已保存')
  })
  it.each([0, .05, 7.95, 8])('播放头%s不在合法切口内，不改变内容或清空重做', async time => {
    const { page } = await openWithMusic()
    await page.get('.audio-clip').trigger('click')
    await page.get('.audio-volume').setValue('50')
    await clickAction(page, '撤销编辑')
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 800 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 100 + time * 100 })
    await clickAction(page, '分割音频')
    expect(page.findAll('.audio-clip')).toHaveLength(1)
    expect(page.get('.audio-inspector').text()).toContain('至少各保留0.1秒')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
  })
  it('恰好0.1秒的浮点切口允许分割；100段上限不产生历史', async () => {
    const project = saved()
    project.snapshot.audioClips = [{ ...music(), id: 'tiny', start: .1, sourceStart: .2, sourceEnd: .4 }]
    const { page, video } = await openWithMusic(project)
    await page.get('.audio-clip').trigger('click')
    video.currentTime = 1.2
    await clickAction(page, '分割音频')
    expect(page.findAll('.audio-clip')).toHaveLength(2)
    page.unmount()
    project.snapshot.audioClips = Array.from({ length: 100 }, (_, i) => ({ ...music(), id: `a${i}`, start: i, sourceStart: 0, sourceEnd: 1 }))
    const { page: full, video: fullVideo } = await openWithMusic(project)
    await full.findAll('.audio-clip')[0]!.trigger('click')
    fullVideo.currentTime = 1.5
    await clickAction(full, '分割音频')
    expect(full.findAll('.audio-clip')).toHaveLength(100)
    expect(full.get('.audio-inspector').text()).toContain('最多100个片段')
    expect(actionButton(full, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('选择不seek，音量和删除仅影响选中段，删除不前移另一段或视频；撤销逐步恢复', async () => {
    const { page, video } = await openWithMusic(splitProject())
    video.currentTime = 2.5
    await page.get('.preview-video').trigger('timeupdate')
    await page.findAll('.audio-clip')[1]!.trigger('click')
    expect(video.currentTime).toBe(2.5)
    await page.get('.audio-volume').setValue('10')
    expect(page.findComponent(BackgroundAudio).props('clips').map(a => a.volume)).toEqual([.8, .1])
    await page.get('.delete-audio').trigger('click')
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual([pieces()[0]])
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
    await clickAction(page, '撤销编辑')
    await page.findAll('.audio-clip')[0]!.trigger('click')
    await page.get('.delete-audio').trigger('click')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toMatchObject({ id: 'audio-b', start: 5, sourceStart: 5, volume: .1 })
    await clickAction(page, '撤销编辑')
    await clickAction(page, '撤销编辑')
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual(pieces())
  })
  it('数值编辑不能覆盖其他段；失败保留选择、内容和历史', async () => {
    const { page } = await openWithMusic(splitProject())
    await page.findAll('.audio-clip')[0]!.trigger('click')
    await page.get('.audio-start').setValue('4')
    await page.get('.audio-source-end').setValue('8')
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual(pieces())
    expect(page.get('.audio-inspector').text()).toContain('重叠')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await page.get('.audio-start').setValue('2')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.start).toBe(2)
    expect(page.findComponent(BackgroundAudio).props('clips')[1]).toEqual(pieces()[1])
  })
  it.each(['move', 'start', 'end'])('音频%s拖动按邻居边界限位，松手一次提交且不改变另一段', async mode => {
    const { page } = await openWithMusic(splitProject())
    const index = mode === 'start' ? 1 : 0
    await page.findAll('.audio-clip')[index]!.trigger('click')
    const selector = mode === 'move' ? '.audio-clip.is-selected' : `.audio-handle-${mode}`
    const handle = audioHandle(page, selector, 800)
    await pointer(handle, 'pointerdown', 400)
    await pointer({ element: window }, 'pointermove', mode === 'start' ? -100 : 1200)
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual(pieces())
    await pointer({ element: window }, 'pointerup', mode === 'start' ? -100 : 1200)
    const after = page.findComponent(BackgroundAudio).props('clips')
    expect(after[1 - index]).toEqual(pieces()[1 - index])
    const expected = { move: { start: 3, sourceStart: 2, sourceEnd: 4 },
      start: { start: 3, sourceStart: 3, sourceEnd: 8 }, end: { start: 1, sourceStart: 2, sourceEnd: 6 } }
    expect(after[index]).toMatchObject(expected[mode as keyof typeof expected])
    await clickAction(page, '撤销编辑')
    expect(page.findComponent(BackgroundAudio).props('clips')).toEqual(pieces())
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('5秒视频+300秒音乐按同一比例显示，缩放不改工程，适配回到全部素材', async () => {
    const { page } = await openWithMusic(longProject())
    expect(parseFloat((page.get('.video-clip').element as HTMLElement).style.width)).toBeCloseTo(5 / 300 * 100)
    expect((page.get('.audio-clip').element as HTMLElement).style.width).toBe('100%')
    expect(page.get('.timeline-mark:last-child').text()).toBe('05:00')
    await page.get('.timeline-zoom-input').setValue('6')
    expect((page.get('.timeline-body').element as HTMLElement).style.width).toBe('6400%')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await page.get('button[title="适配全部素材"]').trigger('click')
    expect((page.get('.timeline-body').element as HTMLElement).style.width).toBe('100%')
    expect(saveEditorProject).not.toHaveBeenCalled()
  })
  it('横向滚动后的负left坐标仍按整轴定位到纯音频区，并能返回视频', async () => {
    const { page } = await openWithMusic(longProject())
    await page.get('.timeline-zoom-input').setValue('1')
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: -500, width: 1200 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 220 })
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(180)
    expect(page.get('.preview-video').attributes('style')).toContain('hidden')
    expect(page.get('.empty-frame-caption').text()).toContain('无视频画面')
    await page.get('.timeline-ruler').trigger('click', { clientX: -492 })
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(2)
    expect(page.get('.preview-video').attributes('style')).not.toContain('hidden')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
  })
  it('音频出点拖动只改草稿，松手一次提交；撤销、重做和保存保留范围', async () => {
    const { page } = await openWithMusic(longProject())
    await page.get('.audio-clip').trigger('click')
    const handle = audioHandle(page)
    await pointer(handle, 'pointerdown', 700)
    await pointer({ element: window }, 'pointermove', 340)
    expect(page.get('.audio-source-end').element).toHaveProperty('value', '120.00')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.sourceEnd).toBe(300)
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await pointer({ element: window }, 'pointerup', 340)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.sourceEnd).toBe(120)
    expect(page.get('.timeline-mark:last-child').text()).toBe('02:00')
    await clickAction(page, '撤销编辑')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.sourceEnd).toBe(300)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'music-project', version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.audioClips?.[0]).toMatchObject({ sourceStart: 0, sourceEnd: 120, start: 0 })
  })
  it('左侧裁剪同时调整素材入点和成片位置，移动主体只改成片位置', async () => {
    const { page } = await openWithMusic(longProject())
    await page.get('.audio-clip').trigger('click')
    const left = audioHandle(page, '.audio-handle-start')
    await pointer(left, 'pointerdown', 100)
    await pointer({ element: window }, 'pointerup', 220)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toMatchObject({ start: 60, sourceStart: 60, sourceEnd: 300 })
    const body = audioHandle(page, '.audio-clip')
    await pointer(body, 'pointerdown', 220)
    await pointer({ element: window }, 'pointerup', 100)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toMatchObject({ start: 0, sourceStart: 60, sourceEnd: 300 })
    expect(page.get('.timeline-mark:last-child').text()).toBe('04:00')
  })
  it.each(['Escape', 'pointercancel', 'blur', 'scroll', 'resize', 'lostpointercapture'])(
    '音频手势%s丢弃草稿，不记历史、不清空重做', async reason => {
      const { page } = await openWithMusic(longProject())
      await page.get('.audio-clip').trigger('click')
      await page.get('.audio-volume').setValue('50')
      await clickAction(page, '撤销编辑')
      const handle = audioHandle(page)
      await pointer(handle, 'pointerdown', 700)
      await pointer({ element: window }, 'pointermove', 340)
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'pointercancel') await pointer({ element: window }, reason, 340)
      else if (reason === 'lostpointercapture') await pointer(handle, reason, 340)
      else window.dispatchEvent(new Event(reason))
      await flushPromises()
      await pointer({ element: window }, 'pointerup', 340)
      expect(page.findComponent(BackgroundAudio).props('clips')[0]!.sourceEnd).toBe(300)
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
      expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    },
  )
  it('音频数值裁剪校验不通过不产生历史；范围、位置与音量能独立调整', async () => {
    const { page } = await openWithMusic(longProject())
    await page.get('.audio-clip').trigger('click')
    await page.get('.audio-source-end').setValue('301')
    await page.get('.audio-start').setValue('-1')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toEqual(expect.objectContaining({ ...longProject().snapshot.backgroundAudio, id: 'legacy-audio-music-1', start: 0, sourceStart: 0, sourceEnd: 300 }))
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await page.get('.audio-source-start').setValue('60')
    await page.get('.audio-source-end').setValue('65')
    await page.get('.audio-start').setValue('2')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toMatchObject({ sourceStart: 60, sourceEnd: 65, start: 2, volume: .8 })
    expect(page.findComponent(BackgroundAudio).props('projectDuration')).toBe(7)
  })
  it('纯音频区可从定位位置续播，单调时钟推进到音频片尾才停止；视频结束会自动进入尾部', async () => {
    const { page, video } = await openWithMusic(longProject())
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    let frame!: FrameRequestCallback
    vi.mocked(window.requestAnimationFrame).mockImplementation(callback => { frame = callback; return 1 })
    Object.defineProperties(video, {
      readyState: { configurable: true, value: 4 },
      seeking: { configurable: true, value: false },
      paused: { configurable: true, value: false },
    })
    await clickAction(page, '预览成片')
    await flushPromises()
    video.currentTime = 5
    await page.get('.preview-video').trigger('timeupdate')
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(5)
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    now = 6000; frame(now); await flushPromises()
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(10)
    await clickAction(page, '停止成片预览')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 460 })
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(180)
    await clickAction(page, '预览成片')
    now += 120000; frame(now); await flushPromises()
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(300)
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
    expect(actionButton(page, '预览成片').exists()).toBe(true)
  })
  it('预览区控制在纯音频区也能从播放头播放、暂停和续播', async () => {
    const { page } = await openWithMusic()
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 800 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 600 })
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    let frame!: FrameRequestCallback
    vi.mocked(window.requestAnimationFrame).mockImplementation(callback => { frame = callback; return 1 })
    await page.get('.preview-play-toggle').trigger('click')
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(5)
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    now = 1500; frame(now); await flushPromises()
    await page.get('.preview-play-toggle').trigger('click')
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(5.5)
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
    await page.get('.preview-play-toggle').trigger('click')
    now = 2000; frame(now); await flushPromises()
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(6)
    expect(page.get('.preview-video').attributes('style')).toContain('hidden')
  })
  it('删除全部视频并重新打开的音频工程仍可定位、播放和裁剪，不会复活视频', async () => {
    const project = longProject()
    project.snapshot.clips = []
    project.snapshot.selectedClipId = null
    routeState.current!.params = { projectId: project.id }
    vi.mocked(getEditorProject).mockResolvedValue(project)
    const page = mount(EditorPage); wrapper = page
    await flushPromises()
    expect(page.find('.preview-video').exists()).toBe(false)
    expect(page.find('.timeline-body').exists()).toBe(true)
    expect(page.findAll('.video-clip')).toHaveLength(0)
    await clickAction(page, '预览成片')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(0)
    await clickAction(page, '停止成片预览')
    await page.get('.audio-clip').trigger('click')
    await page.get('.audio-source-end').setValue('30')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.sourceEnd).toBe(30)
    await clickAction(page, '撤销编辑')
    expect(page.findComponent(BackgroundAudio).props('projectDuration')).toBe(300)
    expect(page.findAll('.video-clip')).toHaveLength(0)
  })
  it('纯音频区的字幕按成片播放头分割，不错误读取停在5秒的视频进度', async () => {
    const project = longProject()
    project.snapshot.subtitles = [{ id: 'tail-subtitle', text: '尾部字幕', start: 20, end: 24, fontSize: 36, color: '#ffffff' }]
    const { page } = await openWithMusic(project)
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 144 })
    await page.get('.subtitle-clip').trigger('click')
    expect(page.get('.subtitle-overlay').text()).toContain('尾部字幕')
    await clickAction(page, '分割字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '22.00')
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '24.00')
  })
  it('视频排序的位移按完整三轨轴换算，不能继续按5秒视频长度换算', async () => {
    const project = longProject()
    project.snapshot.clips = [{ id: 'a', assetId: 'asset-1', sourceStart: 0, sourceEnd: 2 },
      { id: 'b', assetId: 'asset-1', sourceStart: 2, sourceEnd: 5 }]
    project.snapshot.selectedClipId = 'a'
    const { page } = await openWithMusic(project)
    const { clip } = prepareClipReorder(page, 0, 600)
    await pointer(clip, 'pointerdown', 100)
    // 6px在300秒/600px轴上是3秒，应跨过第二段中心3.5秒。
    await pointer({ element: window }, 'pointermove', 106)
    expect(parseFloat((page.get('.clip-insert-marker').element as HTMLElement).style.left)).toBeCloseTo(5 / 300 * 100)
    await pointer({ element: window }, 'pointerup', 106)
    expect(clipLabels(page)).toEqual(['片段1：2.00～5.00秒', '片段2：0.00～2.00秒'])
  })
  it('上传后读实际音频时长才一次入轨，选中音乐不开放视频工具；一次撤销恢复', async () => {
    const { page } = await openEditor()
    await upload(page)
    expect(uploadEditorAudio).toHaveBeenCalledOnce()
    expect(readAssetDuration).toHaveBeenCalledWith('music-1', expect.any(AbortSignal), 'audio')
    expect(page.findAll('.audio-clip')).toHaveLength(1)
    expect(page.get('.audio-inspector').text()).toContain('我的配乐.wav')
    expect(page.find('button[title="分割"]').exists()).toBe(false)
    // 编辑助手现在可以新增字幕；能输入不代表开放了视频裁剪工具。
    expect(page.get('#trim-instruction').attributes('disabled')).toBeUndefined()
    expect(page.get('.upload-audio input').attributes('disabled')).toBeDefined()
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    await clickAction(page, '撤销编辑')
    expect(page.find('.audio-clip').exists()).toBe(false)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.find('.audio-clip').exists()).toBe(true)
  })
  it.each(['upload', 'metadata'])('音乐%s失败不改工程、不清空重做记录', async phase => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '撤销编辑')
    if (phase === 'upload') vi.mocked(uploadEditorAudio).mockRejectedValueOnce(new Error('音频上传失败'))
    else vi.mocked(readAssetDuration).mockRejectedValueOnce(new Error('音频无法读取'))
    await upload(page)
    expect(page.find('.audio-clip').exists()).toBe(false)
    expect(page.text()).toContain(phase === 'upload' ? '音频上传失败' : '音频无法读取')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
  })
  it('音乐选择不seek；音量/删除共用历史，撤销恢复音乐但不删除资产或视频', async () => {
    const { page, video } = await openWithMusic()
    video.currentTime = 2.5
    await page.get('.preview-video').trigger('timeupdate')
    await page.get('.audio-clip').trigger('click')
    expect(video.currentTime).toBe(2.5)
    expect(page.get('.inspector-heading').text()).toContain('音频属性')
    expect(page.findAll('.trim-handle')).toHaveLength(0)
    await page.get('.audio-volume').setValue('25')
    expect(page.get('.audio-volume').element).toHaveProperty('value', '25')
    await page.get('.delete-audio').trigger('click')
    expect(page.find('.background-audio').exists()).toBe(false)
    await clickAction(page, '撤销编辑')
    await page.get('.audio-clip').trigger('click')
    expect(page.get('.audio-volume').element).toHaveProperty('value', '25')
    await clickAction(page, '撤销编辑')
    expect(page.get('.audio-volume').element).toHaveProperty('value', '80')
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
    expect(uploadEditorAudio).not.toHaveBeenCalled()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await selectTrackClip(page, 0)
    expect(page.find('.audio-inspector').exists()).toBe(false)
    expect(page.find('button[title="分割"]').exists()).toBe(true)
  })
  it('音量无变化/越界不记空历史，0%合法', async () => {
    const { page } = await openWithMusic()
    await page.get('.audio-clip').trigger('click')
    await page.get('.audio-volume').setValue('101')
    expect(page.get('.audio-volume').element).toHaveProperty('value', '80')
    await page.get('.audio-volume').setValue('80')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await page.get('.audio-volume').setValue('0')
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.volume).toBe(0)
  })
  it('保存期间修改音乐音量，旧保存只能确认旧内容；重新打开恢复提交的音乐', async () => {
    const { page } = await openWithMusic()
    await page.get('.audio-clip').trigger('click')
    await page.get('.audio-volume').setValue('50')
    let finish!: (project: EditorProject) => void
    vi.mocked(saveEditorProject).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await page.get('.audio-volume').setValue('25')
    finish({ id: 'music-project', version: 2, ...submitted })
    await flushPromises()
    expect(submitted.snapshot.audioClips?.[0]?.volume).toBe(.5)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.volume).toBe(.25)
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    page.unmount()
    const { page: restored } = await openWithMusic({ id: 'music-project', version: 2, ...submitted })
    await restored.get('.audio-clip').trigger('click')
    expect(restored.get('.audio-volume').element).toHaveProperty('value', '50')
    expect(restored.get('.project-toolbar').text()).toContain('已保存')
  })
  it('真实playing驱动音乐，waiting/seeking暂停，素材预览和离页不会留音乐播放', async () => {
    const { page, video } = await openWithMusic()
    let paused = false
    Object.defineProperty(video, 'paused', { configurable: true, get: () => paused })
    video.currentTime = 2.5
    await page.get('.preview-video').trigger('playing')
    const musicPlayer = page.findComponent(BackgroundAudio)
    expect(musicPlayer.props('time')).toBe(1.5)
    expect(musicPlayer.props('playing')).toBe(true)
    await page.get('.preview-video').trigger('waiting')
    expect(musicPlayer.props('playing')).toBe(false)
    video.currentTime = 3.5
    await page.get('.preview-video').trigger('playing')
    expect(musicPlayer.props('time')).toBe(2.5)
    expect(musicPlayer.props('playing')).toBe(true)
    await page.get('.preview-video').trigger('seeking')
    expect(musicPlayer.props('playing')).toBe(false)
    paused = true
    await page.get('.preview-video').trigger('playing') // 晚到playing不能让暂停的音乐复活。
    expect(musicPlayer.props('playing')).toBe(false)
    await page.get('.asset-preview-button').trigger('click')
    expect(musicPlayer.props('playing')).toBe(false)
    page.unmount(); wrapper = undefined
  })
  it('跨素材成片预览切源等待暂停音乐，新片段playing后使用累计成片时间', async () => {
    const project = saved()
    project.snapshot.assets = [{ id: 'asset-1', name: 'A', duration: 5 }, { id: 'asset-2', name: 'B', duration: 5 }]
    project.snapshot.clips = [
      { id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 3 },
      { id: 'clip-2', assetId: 'asset-2', sourceStart: 2, sourceEnd: 5 },
    ]
    const { page, video } = await openWithMusic(project)
    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    await clickAction(page, '预览成片')
    await flushPromises()
    await page.get('.preview-video').trigger('playing')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    video.currentTime = 3
    await page.get('.preview-video').trigger('timeupdate')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
    const second = page.get('.preview-video').element as HTMLVideoElement
    Object.defineProperty(second, 'duration', { configurable: true, value: 5 })
    Object.defineProperty(second, 'paused', { configurable: true, value: false })
    await page.get('.preview-video').trigger('loadedmetadata')
    await flushPromises()
    second.currentTime = 3
    await page.get('.preview-video').trigger('playing')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(3) // A的2秒+B源3-源入点2。
    await clickAction(page, '停止成片预览')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
  })
  it('切项目后旧音频导入不能挂到新项目', async () => {
    const { page } = await openEditor()
    let duration!: (value: number) => void
    vi.mocked(readAssetDuration).mockImplementationOnce(() => new Promise(resolve => { duration = resolve }))
    await upload(page)
    routeState.current!.params = { projectId: 'other' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ ...saved(), id: 'other', snapshot: { ...saved().snapshot, backgroundAudio: null } })
    await flushPromises()
    duration(8)
    await flushPromises()
    expect(page.find('.background-audio').exists()).toBe(false)
    expect(page.find('.audio-clip').exists()).toBe(false)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('视频删空保留音乐引用与修正入口，音乐不播放；撤销恢复视频', async () => {
    const { page } = await openWithMusic()
    await clickAction(page, '删除片段')
    expect(page.find('.preview-video').exists()).toBe(false)
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(false)
    expect(page.findComponent(BackgroundAudio).props('time')).toBe(0)
    await page.get('.audio-list-item').trigger('click')
    expect(page.find('.audio-inspector').exists()).toBe(true)
    await clickAction(page, '撤销编辑')
    expect(page.find('.preview-video').exists()).toBe(true)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.assetId).toBe('music-1')
  })
  it('音乐解码失败只显示局部错误，不停止视频或删除音乐快照', async () => {
    const { page, video } = await openWithMusic()
    Object.defineProperty(video, 'paused', { configurable: true, value: false })
    await page.get('.preview-video').trigger('playing')
    await page.get('.background-audio').trigger('error')
    expect(page.text()).toContain('背景音乐读取失败')
    expect(page.findComponent(BackgroundAudio).props('playing')).toBe(true)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!).toEqual(expect.objectContaining({ ...music(), id: 'legacy-audio-music-1', start: 0, sourceStart: 0, sourceEnd: 8 }))
    expect(page.get('.project-toolbar').text()).toContain('已保存')
  })
})

describe('字幕轨编辑、时间映射与保存', () => {
  const saved = (): EditorProject => ({ id: 'subtitles', name: '字幕工程', version: 1, snapshot: {
    assetId: 'asset-1', clips: [{ id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 5 }], selectedClipId: 'clip-1',
    subtitles: [{ id: 's1', text: '第一句', start: 0, end: 1, fontSize: 36, color: '#ffffff' },
      { id: 's2', text: '第二句', start: 1, end: 2, fontSize: 36, color: '#ffffff' }],
  } })
  beforeEach(() => {
    routeState.current!.params = { projectId: 'subtitles' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
  })
  async function choose(page: VueWrapper, index = 0) {
    await page.findAll('.subtitle-list-item')[index]!.trigger('click')
  }
  it('字幕吸附最新播放头的成片时间，草稿显示辅助线；松手一次历史，保存/恢复无临时状态', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2.5 // 不发timeupdate，prepare仍应读到最新成片1.5秒。
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 146)
    expect(page.get('.timeline-snap-line').attributes('style')).toContain('left: 37.5%')
    expect(page.get('.timeline-feedback').text()).toContain('已对齐 1.50 秒')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.50')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.50')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(video.currentTime).toBe(2.5)
    await pointer({ element: window }, 'pointerup', 146)
    expect(page.find('.timeline-snap-line').exists()).toBe(false)
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'subtitles', version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(submitted.snapshot.subtitles![1]).toEqual({ ...saved().snapshot.subtitles![1], start: 1.5, end: 2.5 })
    expect(submitted.snapshot.clips).toEqual(saved().snapshot.clips)
    expect(submitted.snapshot).not.toHaveProperty('snapTime')
    page.unmount()
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'subtitles', version: 2, ...submitted })
    const { page: restored } = await openEditor()
    expect(restored.find('.timeline-snap-line').exists()).toBe(false)
    await choose(restored, 1)
    expect(restored.get('.subtitle-start').element).toHaveProperty('value', '1.50')
    expect(restored.get('.subtitle-end').element).toHaveProperty('value', '2.50')
  })
  it('字幕边缘吸附视频成片切点，而不是源素材出入点；不修改视频', async () => {
    const project = saved()
    project.snapshot.clips = [
      { id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 3 },
      { id: 'clip-2', assetId: 'asset-1', sourceStart: 4, sourceEnd: 5 },
    ]
    project.snapshot.subtitles![1]!.end = 1.6
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page } = await openEditor()
    await choose(page, 1)
    const { handle } = prepareSubtitleHandle(page, 'end')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 150)
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(page.get('.timeline-snap-line').attributes('style')).toContain('left: 66.666')
    await pointer({ element: window }, 'pointerup', 150)
    expect(clipLabels(page)).toEqual(['片段1：1.00～3.00秒', '片段2：4.00～5.00秒'])
  })
  it('左边缘靠近其他字幕终点时吸附，远离后恢复自由拖动且隐藏辅助线', async () => {
    const project = saved()
    project.snapshot.subtitles![0]!.end = .75
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await choose(page, 1)
    const { handle } = prepareSubtitleHandle(page, 'start')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 80)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '0.75')
    expect(page.get('.timeline-snap-line').attributes('style')).toContain('left: 18.75%')
    await pointer({ element: window }, 'pointermove', 60)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '0.60')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(page.find('.timeline-snap-line').exists()).toBe(false)
    await pointer({ element: window }, 'pointerup', 60)
    expect(video.currentTime).toBe(1)
    expect(page.findAll('.subtitle-list-item')[0]!.text()).toContain('0.00 ～ 0.75')
  })
  it('吸附目标排除自身字幕，不把刚离开原位的字幕又吸回去', async () => {
    const project = saved()
    project.snapshot.subtitles![0]!.end = .5
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page } = await openEditor()
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 106)
    expect(page.find('.timeline-snap-line').exists()).toBe(false)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.06')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.06')
  })
  it('吸附取消不留辅助线、不改工程、不清除重做分支', async () => {
    const { page, video } = await openEditor()
    await choose(page, 1)
    await page.get('.subtitle-size').setValue('48')
    await clickAction(page, '撤销编辑')
    video.currentTime = 2.5
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 146)
    expect(page.find('.timeline-snap-line').exists()).toBe(true)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await flushPromises()
    await pointer({ element: window }, 'pointerup', 146)
    expect(page.find('.timeline-snap-line').exists()).toBe(false)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.get('.subtitle-size').element).toHaveProperty('value', '48')
  })
  it('点击字幕列表或轨道只选中字幕，保留当前画面和播放头', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 3.5
    await page.get('.preview-video').trigger('timeupdate')
    await choose(page, 1)
    expect(video.currentTime).toBe(3.5)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('left: 62.5%')
    await page.findAll('.subtitle-clip')[0]!.trigger('click')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第一句')
    expect(video.currentTime).toBe(3.5)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('left: 62.5%')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
  })
  it('按住刻度连续拖动定位，越界收敛，松手处理最终坐标；保留字幕选择和redo', async () => {
    const { page, video } = await openEditor()
    await choose(page, 1)
    await page.get('.subtitle-size').setValue('48')
    await clickAction(page, '撤销编辑')
    const { timeline, release } = prepareTimelineScrub(page)
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 250)
    expect(video.currentTime).toBe(2.5) // 成片1.5秒 -> 原素材2.5秒。
    expect(page.get('.subtitle-content').attributes('disabled')).toBeDefined()
    await pointer({ element: window }, 'pointermove', 350, { pointerId: 2 })
    expect(video.currentTime).toBe(2.5)
    await pointer({ element: window }, 'pointermove', 20)
    expect(video.currentTime).toBe(1)
    await pointer({ element: window }, 'pointermove', 650)
    expect(video.currentTime).toBe(5)
    await pointer({ element: window }, 'pointerup', 300)
    expect(video.currentTime).toBe(3)
    expect(release).toHaveBeenCalledOnce()
    await timeline.trigger('click', { clientX: 0 }) // 松手补发的click不能再次seek。
    expect(video.currentTime).toBe(3)
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第二句')
    expect(page.get('.subtitle-content').attributes('disabled')).toBeUndefined()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await clickAction(page, '重做编辑')
    expect(page.get('.subtitle-size').element).toHaveProperty('value', '48')
  })
  it('播放头手柄和空白区域均可开始定位，不触发字幕移动或视频裁剪', async () => {
    const { page, video } = await openEditor()
    await choose(page, 1)
    prepareTimelineScrub(page)
    await pointer(page.get('.playhead-handle'), 'pointerdown', 200)
    await pointer({ element: window }, 'pointermove', 350)
    expect(video.currentTime).toBe(3.5)
    await pointer({ element: window }, 'pointerup', 400)
    expect(video.currentTime).toBe(4)
    await pointer(page.get('.subtitle-track'), 'pointerdown', 150)
    await pointer({ element: window }, 'pointerup', 200)
    expect(video.currentTime).toBe(2)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('拖动跨素材时保持播放头位置，使用最新目标等待元数据，返回原素材也不受旧事件影响', async () => {
    const project = saved()
    project.snapshot.assets = [{ id: 'asset-1', name: 'A', duration: 5 }, { id: 'asset-2', name: 'B', duration: 5 }]
    project.snapshot.clips = [
      { id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 3 },
      { id: 'clip-2', assetId: 'asset-2', sourceStart: 2, sourceEnd: 5 },
    ]
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await choose(page, 1)
    prepareTimelineScrub(page, 500)
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 200)
    await pointer({ element: window }, 'pointermove', 400)
    expect(page.get('.preview-video').attributes('src')).toContain('asset-2')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('left: 60%')
    await pointer({ element: window }, 'pointermove', 450)
    const second = page.get('.preview-video').element as HTMLVideoElement
    Object.defineProperty(second, 'duration', { configurable: true, value: 5 })
    await page.get('.preview-video').trigger('loadedmetadata')
    expect(second.currentTime).toBe(3.5)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('left: 70%')
    await pointer({ element: window }, 'pointermove', 200)
    expect(page.get('.preview-video').attributes('src')).toContain('asset-1')
    second.dispatchEvent(new Event('loadedmetadata'))
    const firstAgain = page.get('.preview-video').element as HTMLVideoElement
    Object.defineProperty(firstAgain, 'duration', { configurable: true, value: 5 })
    await page.get('.preview-video').trigger('loadedmetadata')
    await pointer({ element: window }, 'pointerup', 250)
    expect(firstAgain.currentTime).toBe(2.5)
    expect(video).not.toBe(firstAgain)
    expect(page.find('.subtitle-inspector').exists()).toBe(true)
    expect(page.get('.project-toolbar').text()).toContain('已保存')
  })
  it.each(['Escape', 'pointercancel', 'lostpointercapture', 'blur', 'resize', 'scroll', 'route', 'unmount'])(
    '%s结束播放头手势，释放捕获并忽略旧指针事件', async reason => {
      const { page, video } = await openEditor()
      const { timeline, release } = prepareTimelineScrub(page)
      await pointer(page.get('.timeline-ruler'), 'pointerdown', 200)
      await pointer({ element: window }, 'pointermove', 250)
      if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'route') routeState.current!.params = { projectId: 'other' }
      else if (reason === 'unmount') { page.unmount(); wrapper = undefined }
      else if (reason === 'lostpointercapture') await pointer(timeline, reason, 250)
      else if (reason === 'pointercancel') await pointer({ element: window }, reason, 250)
      else window.dispatchEvent(new Event(reason))
      await flushPromises()
      const stoppedAt = video.currentTime
      await pointer({ element: window }, 'pointermove', 400)
      await pointer({ element: window }, 'pointerup', 400)
      expect(video.currentTime).toBe(stoppedAt)
      expect(release).toHaveBeenCalledOnce()
    },
  )
  it('右键、非主指针、零宽度和内容手势期间不启动播放头拖动', async () => {
    const { page, video } = await openEditor()
    const { timeline, capture } = prepareTimelineScrub(page)
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 300, { button: 2 })
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 300, { isPrimary: false })
    expect(capture).not.toHaveBeenCalled()
    vi.spyOn(timeline.element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 0 } as DOMRect)
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 300)
    expect(capture).not.toHaveBeenCalled()
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer(page.get('.timeline-ruler'), 'pointerdown', 300)
    expect(capture).not.toHaveBeenCalled()
    expect(video.currentTime).toBe(1)
    await pointer({ element: window }, 'pointercancel', 100)
  })
  it('字幕分割读取最新成片时间，保留文案/样式/左ID，一次撤销重做并支持保存恢复', async () => {
    const project = saved()
    project.snapshot.subtitles![1] = { ...project.snapshot.subtitles![1]!, fontSize: 48, color: '#ffcc00' }
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({ id: 'subtitles', version: existing!.version + 1, ...input }))
    const { page, video } = await openEditor()
    await choose(page, 1)
    video.currentTime = 2.5 // 不发送timeupdate：函数必须主动读取2.5，映射为成片1.5。
    await clickAction(page, '分割字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(3)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '1.50')
    expect(page.findAll('.subtitle-text')).toHaveLength(1) // 切点只显示右半段，不能双重叠字。
    const save = () => page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await save()
    await flushPromises()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    const [unchanged, left, right] = submitted.snapshot.subtitles!
    expect(unchanged).toEqual(project.snapshot.subtitles![0])
    expect(left).toEqual({ ...project.snapshot.subtitles![1], end: 1.5 })
    expect(right).toEqual({ ...project.snapshot.subtitles![1], id: expect.any(String), start: 1.5 })
    expect(right!.id).not.toBe(left!.id)
    expect(submitted.snapshot.clips).toEqual(project.snapshot.clips)
    expect(getVideoTask).not.toHaveBeenCalled()
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    await save()
    await flushPromises()
    expect(vi.mocked(saveEditorProject).mock.calls[1]![0].snapshot).toEqual(submitted.snapshot)
    page.unmount()
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'subtitles', version: 3, ...submitted })
    const { page: restored } = await openEditor()
    await choose(restored, 2)
    expect(restored.get('.subtitle-start').element).toHaveProperty('value', '1.50')
    expect(restored.get('.subtitle-size').element).toHaveProperty('value', '48')
    expect(restored.get('.subtitle-color').element).toHaveProperty('value', '#ffcc00')
    expect(actionButton(restored, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('分割后的两段可以独立修改，右侧编辑与分割按发生顺序撤销', async () => {
    const { page, video } = await openEditor()
    await choose(page, 1)
    video.currentTime = 2.5
    await clickAction(page, '分割字幕')
    await choose(page, 2)
    await page.get('.subtitle-content').setValue('只修改后半段')
    expect(page.findAll('.subtitle-list-item')[1]!.text()).toContain('第二句')
    expect(page.findAll('.subtitle-list-item')[2]!.text()).toContain('只修改后半段')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第二句')
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    expect(page.find('.subtitle-inspector').exists()).toBe(false) // 被撤销的右段不存在，不保留悬空选择。
  })
  it.each([2, 3, 1.5, 2.05, 2.95, 0])(
    '素材位置%s不满足字幕内分割/最短时长时保留工程与重做分支', async time => {
      const { page, video } = await openEditor()
      await choose(page, 1)
      await page.get('.subtitle-size').setValue('48')
      await clickAction(page, '撤销编辑')
      video.currentTime = time
      await clickAction(page, '分割字幕')
      expect(page.get('.subtitle-inspector').text()).toContain('每段至少保留0.1秒')
      expect(page.findAll('.subtitle-clip')).toHaveLength(2)
      expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
      expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
      expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
      await clickAction(page, '重做编辑')
      expect(page.get('.subtitle-size').element).toHaveProperty('value', '48')
    },
  )
  it('浮点误差下允许两侧恰好0.1秒的分割', async () => {
    const project = saved()
    project.snapshot.subtitles![1]!.end = 1.2
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await choose(page, 1)
    video.currentTime = 2.1
    await clickAction(page, '分割字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(3)
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '1.10')
    expect(page.find('.subtitle-inspector .trim-error').exists()).toBe(false)
  })
  it('刻度定位保留字幕选择，可跨视频片段分割；点击视频才切回视频工具', async () => {
    const project = saved()
    project.snapshot.clips = [
      { id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 3 },
      { id: 'clip-2', assetId: 'asset-1', sourceStart: 4, sourceEnd: 5 },
    ]
    project.snapshot.subtitles![1]!.end = 2.5
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await choose(page, 1)
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 550 })
    expect(video.currentTime).toBe(4.25) // 成片2.25秒，已切到第二片段。
    expect(page.get('.subtitle-inspector').text()).toContain('字幕内容')
    await clickAction(page, '分割字幕')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.25')
    expect(clipLabels(page)).toEqual(['片段1：1.00～3.00秒', '片段2：4.00～5.00秒'])
    await page.findAll('.video-clip')[0]!.trigger('click', { clientX: 200 })
    expect(page.find('.subtitle-inspector').exists()).toBe(false)
    expect(page.find('button[title="分割"]').exists()).toBe(true)
  })
  it('100条字幕时显示上限原因，不创建第101条或空历史', async () => {
    const project = saved()
    project.snapshot.subtitles = Array.from({ length: 100 }, (_, i) => ({ ...project.snapshot.subtitles![0]!, id: `s${i}` }))
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await choose(page)
    video.currentTime = 1.5
    await clickAction(page, '分割字幕')
    expect(page.get('.subtitle-inspector').text()).toContain('最多100条字幕')
    expect(page.findAll('.subtitle-list-item')).toHaveLength(100)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('字幕手势期间分割禁用，入口也不会提交；取消后可正常分割', async () => {
    const { page, video } = await openEditor()
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    video.currentTime = 2.5
    const split = actionButton(page, '分割字幕')
    expect(split.attributes('disabled')).toBeDefined()
    split.element.dispatchEvent(new Event('click', { bubbles: true }))
    await flushPromises()
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    await pointer({ element: window }, 'pointercancel', 100)
    await clickAction(page, '分割字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(3)
    await clickAction(page, '撤销编辑')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  function prepareSubtitleHandle(page: VueWrapper, mode: 'move' | 'start' | 'end', index = 1) {
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 400 } as DOMRect)
    const block = page.findAll('.subtitle-clip')[index]!
    const handle = block.get(mode === 'move' ? '.subtitle-body' : `.subtitle-handle-${mode}`)
    let captured: number | null = null
    const release = vi.fn<() => void>(() => { captured = null })
    Object.defineProperties(handle.element, {
      setPointerCapture: { configurable: true, value: (id: number) => { captured = id } },
      hasPointerCapture: { configurable: true, value: (id: number) => captured === id },
      releasePointerCapture: { configurable: true, value: release },
    })
    return { handle, release }
  }
  it('拖动字幕时轨道/属性/预览显示草稿，正式保存不提前变脏；松手只记一次历史', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2.5 // 原素材2.5秒=成片1.5秒，正在显示第二句。
    await page.get('.preview-video').trigger('timeupdate')
    const originalClips = clipLabels(page)
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 150)
    await pointer({ element: window }, 'pointermove', 200)
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '2.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '3.00')
    expect(page.get('.subtitle-start').attributes('disabled')).toBeDefined()
    expect(page.findAll('.subtitle-clip')[1]!.attributes('style')).toContain('left: 50%')
    expect(page.get('.subtitle-overlay').text()).toBe('')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(page.findAll('button').find(b => b.text() === '保存项目')!.attributes('disabled')).toBeDefined()
    expect(video.currentTime).toBe(2.5)
    expect(clipLabels(page)).toEqual(originalClips)
    await pointer({ element: window }, 'pointerup', 200)
    await handle.trigger('click') // 浏览器的拖后click不能再seek到字幕起点。
    expect(video.currentTime).toBe(2.5)
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    expect(page.get('.subtitle-start').attributes('disabled')).toBeUndefined()
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '2.00')
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'subtitles', version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    const snapshot = vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot
    expect(snapshot.subtitles?.[1]).toMatchObject({ id: 's2', text: '第二句', start: 2, end: 3 })
    expect(snapshot.subtitles?.[0]).toEqual(saved().snapshot.subtitles![0])
    expect(snapshot.clips).toEqual(saved().snapshot.clips)
  })
  it.each([['start', '1.50', '2.00'], ['end', '1.00', '2.50']] as const)(
    '字幕%s手柄只改自己的边界，不触发视频裁剪或时间线定位', async (mode, start, end) => {
      const { page, video } = await openEditor()
      await choose(page, 1)
      const { handle } = prepareSubtitleHandle(page, mode)
      await pointer(handle, 'pointerdown', 200)
      await pointer({ element: window }, 'pointerup', 250)
      await handle.trigger('click')
      expect(page.get('.subtitle-start').element).toHaveProperty('value', start)
      expect(page.get('.subtitle-end').element).toHaveProperty('value', end)
      expect(video.currentTime).toBe(1)
      expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
      await clickAction(page, '撤销编辑')
      expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
      expect(page.get('.subtitle-end').element).toHaveProperty('value', '2.00')
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    },
  )
  it.each(['Escape', 'pointercancel', 'blur', 'resize', 'scroll', 'original-position'])(
    '%s取消/无变化不破坏重做分支，属性恢复正式范围', async reason => {
      const { page } = await openEditor()
      await choose(page, 1)
      await page.get('.subtitle-size').setValue('48')
      await clickAction(page, '撤销编辑')
      const { handle, release } = prepareSubtitleHandle(page, 'move')
      await pointer(handle, 'pointerdown', 100)
      await pointer({ element: window }, 'pointermove', 200)
      if (reason === 'original-position') await pointer({ element: window }, 'pointerup', 100)
      else if (reason === 'Escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      else if (reason === 'pointercancel') await pointer({ element: window }, 'pointercancel', 200)
      else window.dispatchEvent(new Event(reason))
      await flushPromises()
      expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
      expect(page.find('.subtitle-clip.is-dragging').exists()).toBe(false)
      expect(release).toHaveBeenCalledOnce()
      await pointer({ element: window }, 'pointerup', 200)
      expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
      expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
      await clickAction(page, '重做编辑')
      expect(page.get('.subtitle-size').element).toHaveProperty('value', '48')
    },
  )
  it('字幕拖动与布局/视频/AI互斥；完成后选择视频恢复原操作', async () => {
    const { page } = await openEditor()
    const { handle } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 200)
    expect(page.find('button[title="分割"]').exists()).toBe(false)
    expect(page.get('#trim-instruction').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '删除字幕').attributes('disabled')).toBeDefined()
    expect(page.find('button[title="预览所选区间"]').exists()).toBe(false)
    await pointer(page.get('.resizer-left'), 'pointerdown', 100)
    expect(page.get('.editor-workspace').attributes('style')).toContain('300px')
    await selectTrackClip(page, 0)
    expect(page.find('.subtitle-inspector').exists()).toBe(true)
    await pointer({ element: window }, 'pointerup', 200)
    await selectTrackClip(page, 0)
    expect(page.get('.inspector-heading').text()).toContain('视频属性')
    expect(page.find('button[title="分割"]').exists()).toBe(true)
    expect(page.findAll('.trim-handle')).toHaveLength(2)
    expect(page.find('button[title="预览所选区间"]').exists()).toBe(true)
    expect(page.findAll('.subtitle-handle')).toHaveLength(0)
  })
  it('普通字幕点击只选中、不定位；选中才显示两侧手柄', async () => {
    const { page, video } = await openEditor()
    const { handle } = prepareSubtitleHandle(page, 'move')
    expect(page.findAll('.subtitle-handle')).toHaveLength(0)
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointerup', 102)
    await handle.trigger('click')
    expect(video.currentTime).toBe(1)
    expect(page.findAll('.subtitle-handle')).toHaveLength(2)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('切项目取消字幕草稿，旧pointerup不能修改新工程', async () => {
    const { page } = await openEditor()
    const { handle, release } = prepareSubtitleHandle(page, 'move')
    await pointer(handle, 'pointerdown', 100)
    await pointer({ element: window }, 'pointermove', 200)
    routeState.current!.params = { projectId: 'other' }
    await flushPromises()
    expect(release).toHaveBeenCalledOnce()
    await pointer({ element: window }, 'pointerup', 200)
    expect(page.find('.subtitle-clip.is-dragging').exists()).toBe(false)
    expect(page.findAll('.subtitle-list-item')[1]!.text()).toContain('1.00 ～ 2.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('恢复字幕不产生历史；按成片时间而非素材时间显示，切点不重复', async () => {
    const { page, video } = await openEditor()
    expect(video.currentTime).toBe(1)
    expect(page.get('.subtitle-overlay').text()).toBe('第一句')
    video.currentTime = 2
    await page.get('.preview-video').trigger('timeupdate')
    expect(page.get('.subtitle-overlay').text()).toBe('第二句')
    video.currentTime = 3
    await page.get('.preview-video').trigger('seeking')
    expect(page.get('.subtitle-overlay').text()).toBe('')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(page.findAll('.subtitle-clip')[1]!.attributes('style')).toContain('left: 25%')
  })
  it('添加字幕使用当前成片位置，只有一次历史，不新增素材或视频任务', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await page.get('.preview-video').trigger('timeupdate')
    await clickAction(page, '添加字幕')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '1.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '4.00')
    expect(page.get('.inspector-heading').text()).toContain('字幕属性')
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    expect(page.findAll('.subtitle-clip')).toHaveLength(3)
    expect(page.findAll('.video-clip')).toHaveLength(1)
    expect(getVideoTask).not.toHaveBeenCalled()
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(3)
  })
  it('片尾添加从0秒开始，不产生零时长字幕', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 5
    await page.get('.preview-video').trigger('timeupdate')
    await clickAction(page, '添加字幕')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '0.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '3.00')
  })
  it('选择字幕只切属性不定位，视频工具/Agent不误操作；选回同一视频恢复属性', async () => {
    const { page, video } = await openEditor()
    await choose(page, 1)
    expect(video.currentTime).toBe(1)
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第二句')
    expect(page.find('button[title="分割"]').exists()).toBe(false)
    expect(page.get('#trim-instruction').attributes('disabled')).toBeUndefined()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await selectTrackClip(page, 0)
    expect(page.find('.subtitle-inspector').exists()).toBe(false)
    expect(page.get('.inspector-heading').text()).toContain('视频属性')
    expect(page.find('button[title="分割"]').exists()).toBe(true)
  })
  it('文本/时间/字号/颜色修改复用工程历史，撤销恢复完整对象', async () => {
    const { page } = await openEditor()
    await choose(page)
    await page.get('.subtitle-content').setValue('你好，小猫')
    await page.get('.subtitle-end').setValue('1.5')
    await page.get('.subtitle-size').setValue('48')
    await page.get('.subtitle-color').setValue('#ffcc00')
    expect(page.get('.subtitle-overlay').text()).toBe('你好，小猫')
    expect(page.get('.subtitle-text').attributes('style')).toContain('--subtitle-size: 48')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-color').element).toHaveProperty('value', '#ffffff')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-size').element).toHaveProperty('value', '36')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '1.00')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第一句')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    await clickAction(page, '重做编辑')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '你好，小猫')
  })
  it('非法/无变化输入不记历史、不清重做，表单恢复正式值', async () => {
    const { page } = await openEditor()
    await choose(page)
    await page.get('.subtitle-content').setValue('新文字')
    await clickAction(page, '撤销编辑')
    await page.get('.subtitle-content').setValue('   ')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '第一句')
    expect(page.get('.subtitle-inspector').text()).toContain('1～200字')
    await page.get('.subtitle-start').setValue('2')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '0.00')
    await page.get('.subtitle-size').setValue('11')
    expect(page.get('.subtitle-size').element).toHaveProperty('value', '36')
    await page.get('.subtitle-content').setValue('第一句')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '新文字')
  })
  it('删除字幕只删文字对象，撤销/重做不改变视频片段', async () => {
    const { page } = await openEditor()
    await choose(page)
    await clickAction(page, '删除字幕')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(page.findAll('.video-clip')).toHaveLength(1)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    await clickAction(page, '重做编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(clipLabels(page)).toEqual(['片段1：1.00～5.00秒'])
  })
  it('视频变短/删空后字幕仍撑开成片范围，能在轨道选中、修正或删除', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '将当前位置设为终点')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    expect(page.find('.subtitle-outside-list').exists()).toBe(false)
    await page.findAll('.subtitle-clip')[1]!.trigger('click')
    await page.get('.subtitle-content').setValue('仍可编辑')
    await page.get('.subtitle-start').setValue('0')
    await page.get('.subtitle-end').setValue('1')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    await selectTrackClip(page, 0)
    await clickAction(page, '删除片段')
    expect(page.find('.preview-video').exists()).toBe(false)
    expect(page.findAll('.subtitle-list-item')).toHaveLength(2)
    await choose(page)
    await clickAction(page, '删除字幕')
    expect(page.findAll('.subtitle-list-item')).toHaveLength(1)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-list-item')).toHaveLength(2)
  })
  it('源素材预览不叠成片字幕，选择字幕返回且不让源进度改作品', async () => {
    const { page } = await openEditor()
    await page.get('.asset-preview-button').trigger('click')
    expect(page.get('.source-preview').find('.subtitle-overlay').exists()).toBe(false)
    expect(page.findAll('.subtitle-text')).toHaveLength(0)
    await choose(page)
    expect(page.find('.source-preview').exists()).toBe(false)
    expect(page.get('.subtitle-overlay').text()).toBe('第一句')
  })
  it('保存发送字幕，重新挂载与重复元数据事件不覆盖字幕', async () => {
    const { page } = await openEditor()
    await choose(page)
    await page.get('.subtitle-content').setValue('持久化字幕')
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'subtitles', version: 2, ...input }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    await flushPromises()
    const input = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(input.snapshot.subtitles?.[0]?.text).toBe('持久化字幕')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    page.unmount()
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'subtitles', version: 2, ...input })
    const { page: restored } = await openEditor()
    await restored.get('.preview-video').trigger('loadedmetadata')
    expect(restored.get('.subtitle-overlay').text()).toBe('持久化字幕')
    expect(restored.findAll('.subtitle-list-item')).toHaveLength(2)
    expect(actionButton(restored, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('A字幕保存途中又改成B，A成功不把B误标为已保存', async () => {
    const { page } = await openEditor()
    await choose(page)
    await page.get('.subtitle-content').setValue('A字幕')
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await page.findAll('button').find(b => b.text() === '保存项目')!.trigger('click')
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await page.get('.subtitle-content').setValue('B字幕')
    expect(submitted.snapshot.subtitles?.[0]?.text).toBe('A字幕')
    finish({ id: 'subtitles', version: 2, ...submitted })
    await flushPromises()
    expect(page.get('.subtitle-content').element).toHaveProperty('value', 'B字幕')
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    expect(saveEditorProject).toHaveBeenCalledOnce()
  })
  it('跨片段切源等待时隐藏旧字幕，B就绪后按新的成片位置显示', async () => {
    const project = saved()
    project.snapshot.clips = [
      { id: 'clip-1', assetId: 'asset-1', sourceStart: 1, sourceEnd: 2 },
      { id: 'clip-2', assetId: 'asset-b', sourceStart: 0, sourceEnd: 1 },
    ]
    project.snapshot.assets = [{ id: 'asset-1', name: 'A', duration: null }, { id: 'asset-b', name: 'B', duration: null }]
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    const { page, video } = await openEditor()
    await clickAction(page, '预览成片')
    await flushPromises()
    expect(page.get('.subtitle-overlay').text()).toBe('第一句')
    video.currentTime = 2
    await page.get('.preview-video').trigger('timeupdate')
    await flushPromises()
    expect(page.get('.preview-video').attributes('src')).toBe('/api/assets/asset-b/file')
    expect(page.get('.subtitle-overlay').text()).toBe('')
    const next = page.get('.preview-video')
    Object.defineProperty(next.element, 'duration', { configurable: true, value: 5 })
    await next.trigger('loadedmetadata')
    await flushPromises()
    expect(page.get('.subtitle-overlay').text()).toBe('第二句')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('100条字幕上限禁用新增；未就绪不允许添加字幕', async () => {
    const project = saved()
    project.snapshot.subtitles = Array.from({ length: 100 }, (_, i) => ({ ...project.snapshot.subtitles![0]!, id: `s${i}` }))
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(actionButton(wrapper, '添加字幕').attributes('disabled')).toBeDefined()
    Object.defineProperty(wrapper.get('.preview-video').element, 'duration', { value: 5 })
    await wrapper.get('.preview-video').trigger('loadedmetadata')
    expect(actionButton(wrapper, '添加字幕').attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('.subtitle-list-item')).toHaveLength(100)
  })
})

describe('已有项目串行自动保存', () => {
  const project = (): EditorProject => ({ id: 'autosave-a', name: '自动保存测试', version: 1, snapshot: {
    assetId: 'asset-1', clips: [{ id: 'clip-a', assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 }], selectedClipId: 'clip-a',
  } })
  async function openSaved() {
    routeState.current!.params = { projectId: 'autosave-a' }
    vi.mocked(getEditorProject).mockResolvedValue(project())
    vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({ ...input, id: existing!.id, version: existing!.version + 1 }))
    return openEditor()
  }
  async function advance(ms = 1000) { await vi.advanceTimersByTimeAsync(ms); await flushPromises() }
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
  afterEach(() => { wrapper?.unmount(); wrapper = undefined; vi.useRealTimers() })

  it('新草稿不自动创建；首次手动保存后自动保存后续内容，地址切换不重置编辑', async () => {
    const { page } = await openEditor()
    await page.get('.video-volume').setValue('35')
    await advance(5000)
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(page.get('.autosave-note').text()).toBe('首次需手动保存')
    vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({ ...input, id: 'created-a', version: (existing?.version ?? 0) + 1 }))
    await page.get('.save-button').trigger('click'); await flushPromises()
    await page.get('.video-volume').setValue('50'); await advance()
    expect(saveEditorProject).toHaveBeenCalledTimes(2)
    expect(vi.mocked(saveEditorProject).mock.calls[1]![1]).toEqual({ id: 'created-a', version: 1 })
    expect(getEditorProject).not.toHaveBeenCalled()
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('恢复不保存；连续未保存改动重置1秒，仅提交最新一份，不增加编辑历史', async () => {
    const { page } = await openSaved()
    await advance(3000); expect(saveEditorProject).not.toHaveBeenCalled()
    await page.get('.video-volume').setValue('35'); await advance(800)
    await page.get('.video-volume').setValue('50'); await advance(999)
    expect(saveEditorProject).not.toHaveBeenCalled()
    await advance(1)
    expect(saveEditorProject).toHaveBeenCalledOnce()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.clips[0]!.volume).toBe(.5)
    expect(page.get('.save-status').text()).toBe('已保存')
    await advance(5000); expect(saveEditorProject).toHaveBeenCalledOnce()
    // 保存不占历史；一次撤销直接回到上一份真正编辑内容35%，而非撤销“保存”。
    await clickAction(page, '撤销编辑')
    expect(page.get('.video-volume').element).toHaveProperty('value', '35')
  })
  it('A保存时连续修改B/C，不并发；A成功只能确认A，随后携带新version补存C', async () => {
    const { page } = await openSaved()
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await page.get('.video-volume').setValue('35'); await advance()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await page.get('.video-volume').setValue('50'); await page.get('.video-volume').setValue('75')
    await advance(5000); expect(saveEditorProject).toHaveBeenCalledOnce()
    expect(page.get('.save-status').text()).toBe('保存中…')
    finish({ ...submitted, id: 'autosave-a', version: 2 }); await flushPromises()
    expect(page.get('.save-status').text()).toBe('未保存')
    expect(page.get('.video-volume').element).toHaveProperty('value', '75')
    await advance()
    expect(saveEditorProject).toHaveBeenCalledTimes(2)
    expect(vi.mocked(saveEditorProject).mock.calls[1]![1]).toEqual({ id: 'autosave-a', version: 2 })
    expect(vi.mocked(saveEditorProject).mock.calls[1]![0].snapshot.clips[0]!.volume).toBe(.75)
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('定时器前手动保存不会再补一次；手动请求期间的新修改仍自动补存', async () => {
    const { page } = await openSaved()
    await page.get('.video-volume').setValue('35'); await advance(800)
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await page.get('.save-button').trigger('click')
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await page.get('.video-volume').setValue('50'); await advance(4000)
    expect(saveEditorProject).toHaveBeenCalledOnce()
    finish({ ...submitted, id: 'autosave-a', version: 2 }); await flushPromises(); await advance()
    expect(saveEditorProject).toHaveBeenCalledTimes(2)
    await advance(3000); expect(saveEditorProject).toHaveBeenCalledTimes(2)
  })
  it.each(['offline', '项目版本冲突'])('%s失败保留编辑并暂停；继续编辑不重试，手动成功才恢复', async error => {
    const { page } = await openSaved()
    vi.mocked(saveEditorProject).mockRejectedValueOnce(new Error(error))
    await page.get('.video-volume').setValue('35'); await advance()
    expect(page.get('.project-error').text()).toBe(error)
    expect(page.get('.autosave-note').text()).toContain('已暂停')
    expect(page.get('.save-status').text()).toBe('未保存')
    await page.get('.video-volume').setValue('50'); await advance(5000)
    expect(saveEditorProject).toHaveBeenCalledOnce()
    expect(page.get('.video-volume').element).toHaveProperty('value', '50')
    // 成功响应只代表网络恢复/版本仍合法；409不会自动获取新version再强行覆盖。
    await page.get('.save-button').trigger('click'); await flushPromises()
    expect(page.get('.autosave-note').text()).toBe('改动后自动保存')
    await page.get('.video-volume').setValue('75'); await advance()
    expect(saveEditorProject).toHaveBeenCalledTimes(3)
  })
  it('非法名称只提示一次并暂停，不无限自动重试', async () => {
    const { page } = await openSaved()
    await page.get('.project-name input').setValue(''); await advance(5000)
    expect(page.get('.project-error').text()).toContain('1～80字')
    expect(page.get('.autosave-note').text()).toContain('已暂停')
    expect(saveEditorProject).not.toHaveBeenCalled()
    await page.get('.project-name input').setValue('新名称'); await advance(5000)
    expect(saveEditorProject).not.toHaveBeenCalled()
    await page.get('.save-button').trigger('click'); await flushPromises()
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('改回已保存内容取消定时器；选择、播放进度、缩放不触发', async () => {
    const { page, video } = await openSaved()
    await page.get('.video-volume').setValue('35'); await advance(500)
    await clickAction(page, '撤销编辑')
    video.currentTime = 2; await page.get('video').trigger('timeupdate')
    await page.get('.timeline-zoom-input').setValue('1')
    await page.get('.video-clip').trigger('click'); await advance(5000)
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('拖拽中不保存正式旧内容或草稿；松手后才保存新范围，取消后不保存', async () => {
    const { page } = await openSaved()
    const { start } = prepareHandles(page)
    await page.get('.video-volume').setValue('35')
    await pointer(start, 'pointerdown', 100); await pointer(start, 'pointermove', 200)
    await advance(2000); expect(saveEditorProject).not.toHaveBeenCalled()
    await pointer(start, 'pointerup', 200); await advance()
    expect(saveEditorProject).toHaveBeenCalledOnce()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.clips[0]!.sourceStart).toBe(1)
    await pointer(start, 'pointerdown', 200); await pointer(start, 'pointermove', 250)
    await advance(2000); await pointer(start, 'pointercancel', 250); await advance(2000)
    expect(saveEditorProject).toHaveBeenCalledOnce()
  })
  it('跨素材加载期间暂停，元数据就绪后恢复；只读取元数据不保存', async () => {
    const p = project()
    p.snapshot.assets = [{ id: 'asset-1', name: 'A', duration: 5 }, { id: 'asset-2', name: 'B', duration: 5 }]
    p.snapshot.clips.push({ id: 'clip-b', assetId: 'asset-2', sourceStart: 0, sourceEnd: 5 })
    routeState.current!.params = { projectId: p.id }
    vi.mocked(getEditorProject).mockResolvedValue(p)
    vi.mocked(saveEditorProject).mockImplementation(async (input, existing) => ({ ...input, id: existing!.id, version: existing!.version + 1 }))
    const { page } = await openEditor()
    await page.get('.video-volume').setValue('35')
    await selectTrackClip(page, 1); await advance(3000)
    expect(saveEditorProject).not.toHaveBeenCalled()
    Object.defineProperty(page.get('video').element, 'duration', { configurable: true, value: 5 })
    await page.get('video').trigger('loadedmetadata'); await advance()
    expect(saveEditorProject).toHaveBeenCalledOnce()
  })
  it('切项目取消旧定时器；旧保存失败不能暂停新工程', async () => {
    const { page } = await openSaved()
    await page.get('.video-volume').setValue('35'); await advance(500)
    const p = { ...project(), id: 'autosave-b', name: '项目B' }
    vi.mocked(getEditorProject).mockResolvedValue(p)
    routeState.current!.params = { projectId: p.id }; await flushPromises()
    Object.defineProperty(page.get('video').element, 'duration', { configurable: true, value: 5 })
    await page.get('video').trigger('loadedmetadata'); await advance(2000)
    expect(saveEditorProject).not.toHaveBeenCalled()
    let fail!: (reason: Error) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
    await page.get('.video-volume').setValue('50'); await advance()
    const c = { ...project(), id: 'autosave-c', name: '项目C' }
    vi.mocked(getEditorProject).mockResolvedValue(c)
    routeState.current!.params = { projectId: c.id }; await flushPromises()
    Object.defineProperty(page.get('video').element, 'duration', { configurable: true, value: 5 })
    await page.get('video').trigger('loadedmetadata')
    fail(new Error('旧保存失败')); await flushPromises(); await advance(2000)
    expect(page.get('.project-name input').element).toHaveProperty('value', '项目C')
    expect(page.get('.autosave-note').text()).toBe('改动后自动保存')
    expect(page.find('.project-error').exists()).toBe(false)
    expect(saveEditorProject).toHaveBeenCalledOnce()
  })
  it('卸载取消待发保存；删空时间线仍可自动保存为空工程', async () => {
    const { page } = await openSaved()
    await clickAction(page, '删除片段'); await advance()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.clips).toEqual([])
    await page.get('.project-name input').setValue('待发')
    page.unmount(); wrapper = undefined; await advance(3000)
    expect(saveEditorProject).toHaveBeenCalledOnce()
  })
})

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
    vi.mocked(requestEditorProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '请确认', proposal: null }))
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    const snapshot = vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot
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

describe('编辑工作台布局与页签', () => {
  it('快捷工具保留在时间线，右侧恢复真实选中对象属性和三个分隔条', async () => {
    const { page } = await openEditor()
    expect(page.find('.editor-workspace > .property-panel').exists()).toBe(false)
    expect(page.find('.timeline-header').exists()).toBe(false)
    expect(page.find('.clip-list').exists()).toBe(false)
    expect(page.get('.timeline-panel').text()).not.toContain('成片时间线')
    expect(page.find('.timeline-ruler').exists()).toBe(true)
    expect(page.find('.video-track').exists()).toBe(true)
    expect(page.find('.subtitle-track').exists()).toBe(true)
    expect(page.find('.audio-track').exists()).toBe(true)
    expect(page.get('.timeline-panel .timeline-toolbar').findAll('.icon-button').length).toBe(12)
    expect(page.get('.timeline-toolbar .add-subtitle').attributes('title')).toBe('添加字幕')
    expect(page.get('.timeline-panel .property-panel').text()).toContain('起点：0.00 秒')
    expect(page.get('button[title="分割"]').find('svg').exists()).toBe(true)
    expect(page.get('.inspector-panel').text()).toContain('视频属性')
    expect(page.findAll('.panel-resizer')).toHaveLength(3)
  })

  it('切换素材与AI页签保留输入，不更改工程或增加历史', async () => {
    const { page } = await openEditor()
    const tabs = page.findAll('.panel-tabs button')
    expect(page.get('.media-library').isVisible()).toBe(true)
    expect(page.get('.agent-panel').isVisible()).toBe(false)
    await tabs[1]!.trigger('click')
    await page.get('#trim-instruction').setValue('保留1到4秒')
    await tabs[0]!.trigger('click')
    expect(page.get('.agent-panel').isVisible()).toBe(false)
    await tabs[1]!.trigger('click')
    expect(page.get('#trim-instruction').element).toHaveProperty('value', '保留1到4秒')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(requestEditorProposal).not.toHaveBeenCalled()
  })

  it('素材卡片加号复用原入轨操作，可以撤销', async () => {
    const { page } = await openEditor()
    await page.get('.asset-add').trigger('click')
    await flushPromises()
    expect(page.findAll('.video-clip')).toHaveLength(2)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.video-clip')).toHaveLength(1)
    expect(page.findAll('.project-asset')).toHaveLength(1)
  })

  it('右侧修改起止点共用范围校验和撤销，不是独立假表单', async () => {
    const { page } = await openEditor()
    await page.get('.inspector-start').setValue('1')
    await page.get('.inspector-end').setValue('4')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '5.00', '4.00')
    expect(page.get('.inspector-end').element).toHaveProperty('value', '5.00')
  })

  it('属性输入非法时回显正式范围，不增加历史', async () => {
    const { page } = await openEditor()
    await page.get('.inspector-start').setValue('6')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.get('.inspector-start').element).toHaveProperty('value', '0.00')
    expect(page.text()).toContain('起点必须早于终点')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })

  it('选择其他片段时右侧属性跟随，不修改片段本身', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await selectTrackClip(page, 0)
    expect(page.get('.inspector-end').element).toHaveProperty('value', '2.00')
    await selectTrackClip(page, 1)
    expect(page.get('.inspector-start').element).toHaveProperty('value', '2.00')
  })
})

describe('原素材预览与时间线隔离', () => {
  function saved(clips = true): EditorProject {
    return { id: 'source-preview-project', name: '素材预览工程', version: 1, snapshot: {
      assetId: 'a', assets: [{ id: 'a', name: 'A.mp4', duration: 5 }, { id: 'b', name: 'B.mp4', duration: 8 }],
      clips: clips ? [{ id: 'clip-a', assetId: 'a', sourceStart: 0, sourceEnd: 5 }] : [],
      selectedClipId: clips ? 'clip-a' : null,
    } }
  }
  async function open() {
    routeState.current!.params = { projectId: 'source-preview-project' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
    const result = await openEditor()
    result.video.currentTime = 2
    await result.page.get('.preview-video').trigger('timeupdate')
    return result
  }
  it('预览B保留A片段选择，源视频进度不推动灰色播放头，不产生历史或未保存状态', async () => {
    const { page, video } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    expect(page.get('.source-preview-video').attributes('src')).toBe('/api/assets/b/file')
    expect(page.get('.preview-video').element).toBe(video)
    expect(page.get('.preview-video').attributes('src')).toBe('/api/assets/a/file')
    expect(page.get('.timeline-preview-content').isVisible()).toBe(false)
    expect(page.get('.video-clip.is-selected').attributes('title')).toContain('0.00～')
    const head = page.get('.timeline-playhead')
    expect(head.classes()).toContain('is-source-preview')
    expect(head.attributes('style')).toContain('left: 40%')
    const source = page.get('.source-preview-video')
    Object.defineProperties(source.element, { videoWidth: { value: 1080 }, videoHeight: { value: 1920 }, duration: { value: 8 } })
    await source.trigger('loadedmetadata')
    expect(page.get('.source-preview .preview-viewport').attributes('style')).toContain('--video-ratio: 0.5625')
    ;(source.element as HTMLVideoElement).currentTime = 6
    await source.trigger('timeupdate')
    expect(head.attributes('style')).toContain('left: 40%')
    expect(video.currentTime).toBe(2)
    expect(page.get('.source-preview-time').text()).toContain('6.0 / 8.0')
    expect(page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(getVideoTask).not.toHaveBeenCalled()
    expect(page.find('.inspector-start').exists()).toBe(false)
    expect(page.get('#trim-instruction').attributes('disabled')).toBeDefined()
  })
  it('返回时间线显示原节点和原位置，恢复彩色指针，并停止源视频', async () => {
    const { page, video } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    const pause = vi.spyOn(page.get('.source-preview-video').element as HTMLVideoElement, 'pause')
    await page.get('.return-timeline').trigger('click')
    expect(pause).toHaveBeenCalled()
    expect(page.find('.source-preview-video').exists()).toBe(false)
    expect(page.get('.preview-video').element).toBe(video)
    expect(page.get('.timeline-preview-content').isVisible()).toBe(true)
    expect(video.currentTime).toBe(2)
    expect(page.get('.timeline-playhead').classes()).not.toContain('is-source-preview')
    expectRange(page, '0.00', '5.00', '5.00')
  })
  it('点击当前已选片段也能退出原素材预览，不被重复选择的早返回挡住', async () => {
    const { page, video } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    await selectTrackClip(page, 0)
    expect(page.find('.source-preview-video').exists()).toBe(false)
    expect(page.get('.preview-video').element).toBe(video)
    expect(page.get('.timeline-playhead').classes()).not.toContain('is-source-preview')
  })
  it('点击时间线刻度退出素材预览，并恢复成片到素材的定位', async () => {
    const { page, video } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 500 } as DOMRect)
    await page.get('.timeline-body').trigger('click', { clientX: 400 })
    expect(page.find('.source-preview-video').exists()).toBe(false)
    expect(video.currentTime).toBe(3)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('left: 60%')
  })
  it('拖动裁剪手柄先返回时间线，结束后仍只有一次范围编辑', async () => {
    const { page } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    expect(page.find('.source-preview-video').exists()).toBe(false)
    await pointer(start, 'pointerup', 200)
    expectRange(page, '1.00', '5.00', '4.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('切换素材会停止上一份素材，主播放器资源始终不变，点击名称也可预览', async () => {
    const { page } = await open()
    await page.findAll('.asset-preview-button')[0]!.trigger('click')
    const oldSource = page.get('.source-preview-video').element as HTMLVideoElement
    const pause = vi.spyOn(oldSource, 'pause')
    await page.findAll('.asset-name')[1]!.trigger('click')
    expect(pause).toHaveBeenCalled()
    expect(page.get('.source-preview-video').element).not.toBe(oldSource)
    expect(page.get('.source-preview-video').attributes('src')).toBe('/api/assets/b/file')
    expect(page.get('.preview-video').attributes('src')).toBe('/api/assets/a/file')
    expect(page.findAll('.project-asset')[1]!.classes()).toContain('is-current')
  })
  it('预览失败不污染成片播放器、范围或保存状态', async () => {
    const { page } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    await page.get('.source-preview-video').trigger('error')
    expect(page.get('.source-preview-error').text()).toContain('素材预览失败')
    await page.get('.return-timeline').trigger('click')
    expect(page.get('.preview-video').attributes('controls')).toBeUndefined()
    expect(page.get('.preview-play-toggle').attributes('disabled')).toBeUndefined()
    expectRange(page, '0.00', '5.00', '5.00')
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('加号仍只负责入轨，退出素材预览，一次撤销可恢复', async () => {
    const { page } = await open()
    await page.findAll('.asset-preview-button')[1]!.trigger('click')
    await page.findAll('.asset-add')[1]!.trigger('click')
    await flushPromises()
    expect(page.findAll('.video-clip')).toHaveLength(2)
    expect(page.find('.source-preview-video').exists()).toBe(false)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.video-clip')).toHaveLength(1)
  })
  it('空时间线也能查看保留的素材，不会重新创建片段', async () => {
    routeState.current!.params = { projectId: 'source-preview-project' }
    vi.mocked(getEditorProject).mockResolvedValue(saved(false))
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.find('.preview-video').exists()).toBe(false)
    await wrapper.findAll('.asset-preview-button')[1]!.trigger('click')
    expect(wrapper.get('.source-preview-video').attributes('src')).toBe('/api/assets/b/file')
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
    expect(wrapper.get('.save-status').text()).toBe('已保存')
    await wrapper.get('.return-timeline').trigger('click')
    expect(wrapper.find('.preview-video').exists()).toBe(false)
    expect(readAssetDuration).not.toHaveBeenCalled()
  })
})

describe('删除片段、空时间线和恢复', () => {
  const saveButton = (page: VueWrapper) => page.findAll('button').find(b => b.text() === '保存项目')!
  async function metadata(page: VueWrapper, duration = 5) {
    Object.defineProperty(page.get('video').element, 'duration', { configurable: true, value: duration })
    await page.get('video').trigger('loadedmetadata'); await flushPromises()
  }
  const saved = (): EditorProject => ({ id: 'deletion', name: '工程', version: 1, snapshot: {
    assetId: 'a', assets: [{ id: 'a', name: 'A', duration: 5 }, { id: 'b', name: 'B', duration: 8 }],
    clips: [
      { id: 'a1', assetId: 'a', sourceStart: 0, sourceEnd: 2 },
      { id: 'b1', assetId: 'b', sourceStart: 1, sourceEnd: 4 },
      { id: 'a2', assetId: 'a', sourceStart: 3, sourceEnd: 5 },
    ], selectedClipId: 'a1',
  } })
  async function openSaved(value = saved()) {
    routeState.current!.params = { projectId: value.id }
    vi.mocked(getEditorProject).mockResolvedValue(value)
    return openEditor()
  }
  it.each([0, 1, 2])('删除第%s段，选后段或前段，保留资产与其余片段ID', async index => {
    const source = saved()
    const { page } = await openSaved(source)
    await selectTrackClip(page, index)
    if (index === 1) await metadata(page, 8)
    const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('不应调用删除接口'))
    await clickAction(page, '删除片段')
    const selectedIndex = index === 2 ? 1 : index
    const selectedId = index === 0 ? 'b1' : 'a2'
    // 尾段删除选择b1，而不是a2。
    const expectedId = index === 2 ? 'b1' : selectedId
    await metadata(page, expectedId === 'b1' ? 8 : 5)
    expect(page.findAll('.video-clip')).toHaveLength(2)
    expect(page.findAll('.video-clip')[selectedIndex]!.classes()).toContain('is-selected')
    vi.mocked(saveEditorProject).mockImplementation(async input => ({ ...input, id: 'deletion', version: 2 }))
    await saveButton(page).trigger('click'); await flushPromises()
    const snapshot = vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot
    expect(snapshot.assets).toEqual(source.snapshot.assets)
    expect(snapshot.clips.map(c => c.id)).toEqual(source.snapshot.clips.filter((_, i) => i !== index).map(c => c.id))
    expect(snapshot.selectedClipId).toBe(expectedId)
    expect(network).not.toHaveBeenCalled()
    expect(getVideoTask).not.toHaveBeenCalled()
  })
  it('删除中间段自动紧邻排列，一次撤销/重做恢复原身份、范围和选择', async () => {
    const { page } = await openSaved()
    await selectTrackClip(page, 1); await metadata(page, 8)
    await clickAction(page, '删除片段'); await metadata(page)
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：3.00～5.00秒'])
    expect(page.findAll('.video-clip')[1]!.attributes('style')).toContain('left: 50%')
    expect(page.get('.preview-time').text()).toContain('/ 4.0 秒')
    await clickAction(page, '撤销编辑'); await metadata(page, 8)
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：1.00～4.00秒', '片段3：3.00～5.00秒'])
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑'); await metadata(page)
    expect(clipLabels(page)).toHaveLength(2)
    expect(uploadEditorVideo).not.toHaveBeenCalled()
  })
  it('最后一段可删除，空状态仍可撤销/重做，元数据不清历史或制造新片段ID', async () => {
    const uuid = vi.spyOn(crypto, 'randomUUID')
    const { page, video } = await openEditor()
    await clickAction(page, '删除片段')
    expect(page.find('video').exists()).toBe(false)
    expect(page.get('.timeline-empty').text()).toContain('时间线为空')
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    expect(actionButton(page, '删除片段').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    expect(page.get('.asset-add').attributes('disabled')).toBeUndefined()
    expect(saveButton(page).attributes('disabled')).toBeUndefined()
    video.dispatchEvent(new Event('loadedmetadata')); video.dispatchEvent(new Event('timeupdate'))
    await flushPromises()
    expect(page.find('video').exists()).toBe(false)
    await clickAction(page, '撤销编辑'); await metadata(page)
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '重做编辑')
    expect(page.find('video').exists()).toBe(false)
    expect(uuid).toHaveBeenCalledOnce()
  })
  it('DOM尚未卸载时旧metadata到达，也不能把刚删空的时间线初始化', async () => {
    const { page, video } = await openEditor()
    actionButton(page, '删除片段').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    video.dispatchEvent(new Event('loadedmetadata'))
    video.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(page.findAll('.video-clip')).toHaveLength(0)
    expect(page.find('video').exists()).toBe(false)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    expect(page.text()).not.toContain('视频加载失败')
  })
  it('删除切源的同一轮DOM更新前，旧素材事件不能冒充新素材元数据或错误', async () => {
    const { page, video } = await openSaved()
    actionButton(page, '删除片段').element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    video.dispatchEvent(new Event('loadedmetadata')); video.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/b/file')
    expect(page.text()).not.toContain('视频加载失败')
    expect(page.text()).toContain('视频就绪后可以设置裁剪范围')
    await metadata(page, 8)
    expectRange(page, '1.00', '4.00', '3.00')
  })
  it('读取失败的片段也能删除，保留素材并通过撤销重试', async () => {
    const { page } = await openEditor()
    await page.get('video').trigger('error')
    expect(actionButton(page, '删除片段').attributes('disabled')).toBeUndefined()
    await clickAction(page, '删除片段')
    expect(page.find('video').exists()).toBe(false)
    expect(page.text()).not.toContain('视频加载失败')
    await clickAction(page, '撤销编辑'); await metadata(page)
    expect(clipLabels(page)).toHaveLength(1)
  })
  it('保存删空工程再重新挂载，素材还在但不加载/复活片段；再次入轨可撤销', async () => {
    const { page } = await openEditor()
    await clickAction(page, '删除片段')
    let persisted!: EditorProject
    vi.mocked(saveEditorProject).mockImplementation(async input => {
      persisted = structuredClone({ ...input, id: 'empty-saved', version: 1 })
      return persisted
    })
    await saveButton(page).trigger('click'); await flushPromises()
    expect(persisted.snapshot).toMatchObject({ assetId: 'asset-1', clips: [], selectedClipId: null })
    expect(persisted.snapshot.assets).toHaveLength(1)
    page.unmount()
    vi.mocked(getEditorProject).mockResolvedValue(persisted)
    // 模拟下一次打开同一个已保存工程，而不是重用保存后的内存状态。
    wrapper = mount(EditorPage)
    await flushPromises()
    expect(wrapper.find('video').exists()).toBe(false)
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
    expect(wrapper.findAll('.project-assets li')).toHaveLength(1)
    expect(wrapper.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(wrapper, '撤销编辑').attributes('disabled')).toBeDefined()
    await wrapper.get('.asset-add').trigger('click'); await flushPromises(); await metadata(wrapper)
    expect(clipLabels(wrapper)).toEqual(['片段1：0.00～5.00秒'])
    expect(actionButton(wrapper, '撤销编辑').attributes('disabled')).toBeUndefined()
    expect(readAssetDuration).not.toHaveBeenCalled()
    await clickAction(wrapper, '撤销编辑')
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
  })
  it('删空后再上传不覆盖原素材，撤销新增后还能撤销之前的删除', async () => {
    const { page } = await openEditor()
    await clickAction(page, '删除片段')
    const input = page.get('input[type="file"]')
    Object.defineProperty(input.element, 'files', { value: [new File(['video'], 'B.mp4')] })
    await input.trigger('change'); await flushPromises(); await metadata(page, 8)
    expect(page.findAll('.project-assets li')).toHaveLength(2)
    expect(clipLabels(page)).toEqual(['片段1：0.00～8.00秒'])
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.project-assets li')).toHaveLength(1)
    expect(page.findAll('.video-clip')).toHaveLength(0)
    await clickAction(page, '撤销编辑'); await metadata(page)
    expect(clipLabels(page)).toEqual(['片段1：0.00～5.00秒'])
    expect(uploadEditorVideo).toHaveBeenCalledOnce()
    expect(readAssetDuration).toHaveBeenCalledOnce()
  })
  it('删除后立即撤销，不必等另一份文件加载，旧节点事件不能覆盖恢复结果', async () => {
    const { page } = await openSaved()
    await clickAction(page, '删除片段') // 选择B，B还没metadata。
    const b = page.get('video').element
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeUndefined()
    await clickAction(page, '撤销编辑'); await metadata(page)
    b.dispatchEvent(new Event('loadedmetadata')); b.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(clipLabels(page)).toHaveLength(3)
    expect(page.get('video').attributes('src')).toBe('/api/assets/a/file')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeUndefined()
  })
  it('恢复阶段媒体未就绪也能删除，后来metadata不会清掉删除历史', async () => {
    routeState.current!.params = { projectId: 'deletion' }
    vi.mocked(getEditorProject).mockResolvedValue(saved())
    wrapper = mount(EditorPage); await flushPromises()
    await clickAction(wrapper, '删除片段')
    expect(wrapper.findAll('.project-assets li')[0]!.text()).not.toContain('读取中')
    await metadata(wrapper, 8)
    expect(clipLabels(wrapper)).toHaveLength(2)
    await clickAction(wrapper, '撤销编辑'); await metadata(wrapper)
    expect(clipLabels(wrapper)).toHaveLength(3)
  })
  it('连续编辑、删空、撤销和新分支仍共用原历史', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    await clickAction(page, '删除片段')
    await clickAction(page, '撤销编辑'); await metadata(page)
    expectRange(page, '1.00', '5.00', '4.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    await clickAction(page, '删除片段')
    expect(actionButton(page, '重做编辑').attributes('disabled')).toBeDefined()
  })
  it('删除使旧Agent请求失效，撤销回来也不应用旧建议', async () => {
    const { page } = await openEditor()
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await clickAction(page, '删除片段')
    expect(signal.aborted).toBe(true)
    await clickAction(page, '撤销编辑'); await metadata(page)
    finish(trimReply(snapshot)); await flushPromises()
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
  it('预览期间删到零段，旧play拒绝不进入新状态', async () => {
    const { page, video } = await openEditor()
    let reject!: (error: Error) => void
    vi.mocked(video.play).mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail }))
    await clickAction(page, '预览成片'); await flushPromises()
    await clickAction(page, '删除片段')
    reject(new Error('old play')); await flushPromises()
    expect(page.text()).not.toContain('成片预览未能继续')
    expect(page.text()).not.toContain('停止成片预览')
    expect(page.find('video').exists()).toBe(false)
    expect(cancelAnimationFrame).toHaveBeenCalled()
  })
  it('正在拖拽时禁止删除，取消后不产生空历史', async () => {
    const { page } = await openEditor()
    const { start } = prepareHandles(page)
    await pointer(start, 'pointerdown', 100)
    expect(actionButton(page, '删除片段').attributes('disabled')).toBeDefined()
    await clickAction(page, '删除片段')
    expect(clipLabels(page)).toHaveLength(1)
    await pointer(start, 'pointercancel', 100)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
  })
  it('保存旧内容期间删空，旧保存回执不能把当前空工程标为已保存', async () => {
    const { page } = await openEditor()
    let finish!: (value: EditorProject) => void
    vi.mocked(saveEditorProject).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await saveButton(page).trigger('click')
    const input = vi.mocked(saveEditorProject).mock.calls[0]![0]
    await clickAction(page, '删除片段')
    finish({ ...input, id: 'saved-a', version: 1 }); await flushPromises()
    expect(page.find('video').exists()).toBe(false)
    expect(page.get('.project-toolbar').text()).toContain('未保存')
    expect(page.findAll('.video-clip')).toHaveLength(0)
  })
  it('旧空工程时长未知时，点击入轨才读取，成功后一次提交且可撤销', async () => {
    routeState.current!.params = { projectId: 'old-empty' }
    vi.mocked(getEditorProject).mockResolvedValue({ id: 'old-empty', name: '旧空工程', version: 1, snapshot: { assetId: 'a', clips: [], selectedClipId: null } })
    wrapper = mount(EditorPage); await flushPromises()
    expect(wrapper.find('video').exists()).toBe(false)
    expect(readAssetDuration).not.toHaveBeenCalled()
    await wrapper.get('.asset-add').trigger('click'); await flushPromises(); await metadata(wrapper, 8)
    expect(readAssetDuration).toHaveBeenCalledWith('a', expect.any(AbortSignal))
    expect(clipLabels(wrapper)).toEqual(['片段1：0.00～8.00秒'])
    await clickAction(wrapper, '撤销编辑')
    expect(wrapper.find('video').exists()).toBe(false)
    expect(wrapper.findAll('.project-assets li')).toHaveLength(1)
  })
  it('旧素材时长读取失败不制造片段；切项目会取消未完成读取', async () => {
    routeState.current!.params = { projectId: 'old-empty' }
    vi.mocked(getEditorProject).mockResolvedValue({ id: 'old-empty', name: '旧空工程', version: 1, snapshot: { assetId: 'a', clips: [], selectedClipId: null } })
    wrapper = mount(EditorPage); await flushPromises()
    vi.mocked(readAssetDuration).mockRejectedValueOnce(new Error('metadata error'))
    await wrapper.get('.asset-add').trigger('click'); await flushPromises()
    expect(wrapper.text()).toContain('metadata error')
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
    expect(actionButton(wrapper, '撤销编辑').attributes('disabled')).toBeDefined()
    let finish!: (n: number) => void
    vi.mocked(readAssetDuration).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await wrapper.get('.asset-add').trigger('click'); await flushPromises()
    const signal = vi.mocked(readAssetDuration).mock.calls[1]![1]
    routeState.current!.params = {}; await flushPromises()
    expect(signal.aborted).toBe(true)
    finish(5); await flushPromises()
    expect(wrapper.findAll('.video-clip')).toHaveLength(0)
    expect(wrapper.findAll('.project-assets li')).toHaveLength(0)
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
    expect(actionButton(page, '预览成片').attributes('disabled')).toBeUndefined()
    expect(page.text()).toContain('尚非无缝播放')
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
    await page.findAll('.asset-add')[1]!.trigger('click')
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
    await selectTrackClip(page, 0)
    oldB.dispatchEvent(new Event('error'))
    oldA.dispatchEvent(new Event('loadedmetadata'))
    await flushPromises()
    expect(page.get('video').element).not.toBe(oldA)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
    expect(page.text()).not.toContain('视频加载失败')
    await metadata(page, 5)
    expectRange(page, '0.00', '5.00', '5.00')
    await selectTrackClip(page, 1); await metadata(page, 8)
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
    await selectTrackClip(page, 0); await metadata(page, 8)
    await clickAction(page, '撤销编辑'); await metadata(page, 3)
    expectRange(page, '1.00', '3.00', '2.00')
    expect(clipLabels(page)).toHaveLength(2)
    await page.get('#trim-instruction').setValue('保留1到2秒')
    vi.mocked(requestEditorProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '确认', proposal: null }))
    await page.get('form').trigger('submit'); await flushPromises()
    expect(vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot).toMatchObject({ projectId: 'two', assetId: 'asset-b', duration: 3 })
  })
  it('生成入口新导入B时，Agent不能把任务A的taskId配给B', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    await page.get('#trim-instruction').setValue('保留1到4秒')
    vi.mocked(requestEditorProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '确认', proposal: null }))
    await page.get('form').trigger('submit'); await flushPromises()
    const s = vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot
    expect(s.assetId).toBe('uploaded-asset')
    expect(s.taskId).toBeUndefined()
    expect(s.projectId).toBeUndefined()
  })
  it('跨素材点击成片位置后，等待对应文件元数据再定位到它的源时间', async () => {
    const { page } = await openEditor()
    await importB(page); await metadata(page, 8)
    await selectTrackClip(page, 0); await metadata(page, 5)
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
    await selectTrackClip(page, 0); await metadata(page, 5)
    expectRange(page, '0.00', '5.00', '5.00')
    await selectTrackClip(page, 1); await metadata(page, 8)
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
    expect(page.findAll('.video-clip')).toHaveLength(0)
    expect(page.findAll('.project-assets li')).toHaveLength(0)
  })
})

describe('跨文件成片顺序预览', () => {
  // 媒体替身只控制事件时序，不把jsdom当作实际解码或无缝播放证明。
  const project = (): EditorProject => ({ id: 'sequence', name: 'A-B-A', version: 1, snapshot: {
    assetId: 'a', assets: [{ id: 'a', name: 'A', duration: 5 }, { id: 'b', name: 'B', duration: 8 }],
    clips: [
      { id: 'a1', assetId: 'a', sourceStart: 1, sourceEnd: 3 },
      { id: 'b1', assetId: 'b', sourceStart: 2, sourceEnd: 5 },
      { id: 'a2', assetId: 'a', sourceStart: 0, sourceEnd: 1 },
    ], selectedClipId: 'a1',
  } })
  async function openSequence(value = project()) {
    routeState.current!.params = { projectId: value.id }
    vi.mocked(getEditorProject).mockResolvedValue(value)
    return openEditor(5)
  }
  async function metadata(page: VueWrapper, duration: number, seeking = false) {
    const video = page.get('video').element as HTMLVideoElement
    Object.defineProperties(video, {
      duration: { configurable: true, value: duration },
      readyState: { configurable: true, value: 1 },
      seeking: { configurable: true, value: seeking },
    })
    await page.get('video').trigger('loadedmetadata')
    await flushPromises()
    return video
  }
  async function start(page: VueWrapper) {
    await clickAction(page, '预览成片')
    await flushPromises()
  }
  async function toB(page: VueWrapper, video: HTMLVideoElement) {
    await start(page)
    video.currentTime = 3
    await page.get('video').trigger('timeupdate')
    await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/b/file')
  }
  async function stop(page: VueWrapper) {
    await page.findAll('button').find(b => b.text() === '停止成片预览')!.trigger('click')
    await flushPromises()
  }

  it('预览区播放按钮跨过同源裁剪切点时跳过删掉的范围，播放头不消失', async () => {
    const value = project()
    value.snapshot.clips = [{ id: 'a1', assetId: 'a', sourceStart: 0, sourceEnd: 1 },
      { id: 'a2', assetId: 'a', sourceStart: 2, sourceEnd: 4 }]
    const { page, video } = await openSequence(value)
    expect(page.get('.preview-video').attributes('controls')).toBeUndefined()
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 100 })
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('暂停预览')
    video.currentTime = .4
    await page.get('video').trigger('timeupdate')
    expect(page.find('.timeline-playhead').exists()).toBe(true)
    video.currentTime = 1.01
    await page.get('video').trigger('timeupdate'); await flushPromises()
    expect(video.currentTime).toBe(2)
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('33.333')
    video.currentTime = 2.5
    await page.get('video').trigger('timeupdate')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('50%')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(saveEditorProject).not.toHaveBeenCalled()
  })
  it('从片段中途继续，而不是回开头；暂停读最新视频位置，再次播放保留位置', async () => {
    const { page } = await openSequence()
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 400 }) // 成片3秒→B素材3秒。
    const b = await metadata(page, 8)
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    expect(b.currentTime).toBe(3)
    expect(page.get('video').attributes('src')).toBe('/api/assets/b/file')
    b.currentTime = 3.4 // 不发送timeupdate，验证暂停直接读取媒体最新位置。
    await page.get('.preview-play-toggle').trigger('click')
    expect(page.get('.transport-time').text()).toBe('3.4 / 6.0 秒')
    expect(page.get('.preview-play-toggle').attributes('title')).toBe('播放成片')
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    expect(b.currentTime).toBe(3.4)
    b.currentTime = 5
    await page.get('video').trigger('timeupdate'); await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/a/file')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('83.333')
  })
  it('跨文件等待和seek期间保留目标播放头；等待中暂停、晚到metadata不自动播放，手动可继续', async () => {
    const { page, video: a } = await openSequence()
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    a.currentTime = 3
    await page.get('video').trigger('timeupdate'); await flushPromises()
    expect(page.get('.timeline-playhead').attributes('style')).toContain('33.333')
    expect(page.get('.transport-time').text()).toBe('2.0 / 6.0 秒')
    expect(page.get('.preview-play-toggle').attributes('disabled')).toBeUndefined()
    await page.get('.preview-play-toggle').trigger('click')
    const b = await metadata(page, 8)
    expect(b.play).toHaveBeenCalledTimes(1)
    expect(b.currentTime).toBe(2)
    expect(page.get('.transport-time').text()).toBe('2.0 / 6.0 秒')
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    expect(b.currentTime).toBe(2)
    expect(b.play).toHaveBeenCalledTimes(2)
    expect(page.find('.timeline-playhead').exists()).toBe(true)
  })
  it('跨文件异步定位时不使用新视频的0秒制造错误播放头', async () => {
    const { page, video: a } = await openSequence()
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    a.currentTime = 3
    await page.get('video').trigger('timeupdate'); await flushPromises()
    const b = await metadata(page, 8, true)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('33.333')
    expect(page.get('.transport-time').text()).toBe('2.0 / 6.0 秒')
    Object.defineProperty(b, 'seeking', { configurable: true, value: false })
    await page.get('video').trigger('seeked'); await flushPromises()
    b.currentTime = 2.6
    await page.get('video').trigger('timeupdate')
    expect(page.get('.transport-time').text()).toBe('2.6 / 6.0 秒')
  })
  it('成片结束后预览区再次播放会从头开始，原素材预览仍独立使用原生控件', async () => {
    const { page, video } = await openSequence()
    // 定位到成片末尾（最后一段的素材终点），然后使用预览区按钮。
    vi.spyOn(page.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 600 } as DOMRect)
    await page.get('.timeline-ruler').trigger('click', { clientX: 700 })
    await page.get('.preview-play-toggle').trigger('click'); await flushPromises()
    expect(video.currentTime).toBe(1)
    expect(page.findAll('.video-clip')[0]!.classes()).toContain('is-selected')
    await page.findAll('.asset-preview-button')[0]!.trigger('click')
    expect(page.get('.source-preview-video').attributes('controls')).toBeDefined()
    expect(page.get('.project-transport').isVisible()).toBe(false)
    expect(page.get('.preview-video').attributes('controls')).toBeUndefined()
  })
  it('按A-B-A切文件、等定位后播放，播放头使用成片时间，最后停止且不修改工程', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    expect(a.play).toHaveBeenCalledTimes(1)
    expect(page.text()).toContain('正在加载下一个片段')
    const b = await metadata(page, 8, true)
    expect(b.currentTime).toBe(2)
    expect(b.play).toHaveBeenCalledTimes(1) // seeked之前没有第二次play。
    expect(page.text()).toContain('正在定位片段起点')
    Object.defineProperty(b, 'seeking', { configurable: true, value: false })
    await page.get('video').trigger('seeked'); await flushPromises()
    expect(b.play).toHaveBeenCalledTimes(2)
    b.currentTime = 3
    await page.get('video').trigger('timeupdate')
    expect(page.get('.preview-time').text()).toContain('成片定位： 3.0 / 6.0 秒')
    expect(page.get('.timeline-playhead').attributes('style')).toContain('50%')
    b.currentTime = 5
    await page.get('video').trigger('timeupdate'); await flushPromises()
    expect(page.get('video').attributes('src')).toBe('/api/assets/a/file')
    // 已卸载B的旧事件不能重复推进到最后或中断新的A。
    b.dispatchEvent(new Event('ended')); b.dispatchEvent(new Event('error'))
    const lastA = await metadata(page, 5)
    expect(lastA.currentTime).toBe(0)
    expect(lastA.play).toHaveBeenCalledTimes(3)
    lastA.currentTime = 1.05
    await page.get('video').trigger('timeupdate')
    expect(page.text()).not.toContain('停止成片预览')
    expect(lastA.currentTime).toBe(1)
    expect(page.get('.timeline-playhead').attributes('style')).toContain('100%')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(clipLabels(page)).toEqual(['片段1：1.00～3.00秒', '片段2：2.00～5.00秒', '片段3：0.00～1.00秒'])
    expect(saveEditorProject).not.toHaveBeenCalled()
    expect(getVideoTask).not.toHaveBeenCalled()
  })
  it('到原文件末尾的ended和timeupdate不能重复切段', async () => {
    const value = project()
    value.snapshot.clips[0]!.sourceEnd = 5
    const { page, video: a } = await openSequence(value)
    await start(page)
    Object.defineProperties(a, { ended: { value: true }, paused: { value: true } })
    a.currentTime = 5
    await page.get('video').trigger('pause')
    await page.get('video').trigger('ended'); await flushPromises()
    a.dispatchEvent(new Event('timeupdate')); a.dispatchEvent(new Event('ended'))
    await metadata(page, 8)
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    expect(a.play).toHaveBeenCalledTimes(2)
  })
  it('加载中可停止，晚到metadata不自动播放，也不会遮住停止按钮', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    expect(page.get('.preview-wait-controls button').text()).toBe('停止成片预览')
    await stop(page)
    await metadata(page, 8)
    expect(a.play).toHaveBeenCalledTimes(1)
    expect(page.text()).not.toContain('停止成片预览')
    expect(page.text()).not.toContain('成片预览未能继续')
  })
  it('定位期间停止，晚到seeked不重新播放', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    const b = await metadata(page, 8, true)
    await stop(page)
    Object.defineProperty(b, 'seeking', { configurable: true, value: false })
    await page.get('video').trigger('seeked'); await flushPromises()
    expect(b.play).toHaveBeenCalledTimes(1)
    expect(page.text()).not.toContain('成片预览未能继续')
  })
  it('手动选择其他片段会退出旧队列，晚到旧加载不能接管', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    const oldB = page.get('video').element
    await selectTrackClip(page, 0)
    oldB.dispatchEvent(new Event('loadedmetadata')); oldB.dispatchEvent(new Event('error'))
    await metadata(page, 5)
    expect(page.text()).not.toContain('停止成片预览')
    expect(a.play).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/a/file')
  })
  it('旧play拒绝不覆盖重新开始的预览', async () => {
    const { page, video: a } = await openSequence()
    let reject!: (error: Error) => void
    vi.mocked(a.play).mockReturnValueOnce(new Promise<void>((_, fail) => { reject = fail }))
    await start(page)
    await stop(page)
    await start(page)
    reject(new Error('old play failed')); await flushPromises()
    expect(page.text()).toContain('停止成片预览')
    expect(page.text()).not.toContain('成片预览未能继续')
  })
  it.each(['error', 'range'])('素材%s失败中断并说明，保留原片段及保存基线', async kind => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    if (kind === 'error') await page.get('video').trigger('error')
    else await metadata(page, 4) // B保存到第5秒，但实际只有4秒。
    await flushPromises()
    expect(page.text()).toContain('成片预览中断')
    expect(page.text()).not.toContain('停止成片预览')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(clipLabels(page)[1]).toBe('片段2：2.00～5.00秒')
    await selectTrackClip(page, 0); await metadata(page, 5)
    expect(actionButton(page, '预览成片').attributes('disabled')).toBeUndefined()
  })
  it('加载超时后明确失败，选回片段可重试，不永久停在读取中', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { page, video: a } = await openSequence()
      await toB(page, a)
      await vi.advanceTimersByTimeAsync(15000); await flushPromises()
      expect(page.text()).toContain('读取视频时长超时')
      expect(page.text()).not.toContain('停止成片预览')
      await selectTrackClip(page, 1); await metadata(page, 8)
      expect(actionButton(page, '预览成片').attributes('disabled')).toBeUndefined()
      expect(a.play).toHaveBeenCalledTimes(1)
    } finally { vi.useRealTimers() }
  })
  it('缓存已就绪而元数据事件尚未送达，也能校验和播放；重复事件不清队列', async () => {
    const { page, video: a } = await openSequence()
    // 使用真实DOM创建时立即模拟缓存就绪，不先主动触发loadedmetadata。
    const original = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag, options) => {
      const element = original(tag, options)
      if (tag === 'video') Object.defineProperties(element, {
        duration: { configurable: true, value: 8 }, readyState: { configurable: true, value: 1 },
      })
      return element
    })
    await toB(page, a)
    await flushPromises()
    expect(a.play).toHaveBeenCalledTimes(2)
    await page.get('video').trigger('loadedmetadata')
    expect(page.text()).toContain('停止成片预览')
    expect(a.play).toHaveBeenCalledTimes(2)
  })
  it('缓冲时只读媒体时间，不根据墙钟让播放头虚假前进', async () => {
    const { page, video: a } = await openSequence()
    await start(page)
    a.currentTime = 2
    await page.get('video').trigger('waiting')
    const calls = vi.mocked(requestAnimationFrame).mock.calls
    calls[calls.length - 1]![0](10000)
    await flushPromises()
    expect(page.get('.preview-time').text()).toContain('成片定位： 1.0 / 6.0 秒')
    expect(a.play).toHaveBeenCalledTimes(1)
  })
  it('加载时切项目会清理等待，旧事件不污染新页面', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    const oldB = page.get('video').element
    routeState.current!.params = {}
    await flushPromises()
    oldB.dispatchEvent(new Event('loadedmetadata')); oldB.dispatchEvent(new Event('error'))
    await flushPromises()
    expect(page.text()).toContain('这是一个空项目')
    expect(page.text()).not.toContain('成片预览未能继续')
    expect(a.play).toHaveBeenCalledTimes(1)
  })
  it('加载时卸载清理等待，晚到metadata不再播放', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    const oldB = page.get('video').element
    page.unmount(); wrapper = undefined
    oldB.dispatchEvent(new Event('loadedmetadata'))
    await flushPromises()
    expect(a.play).toHaveBeenCalledTimes(1)
    expect(cancelAnimationFrame).toHaveBeenCalled()
  })
  it('B播放被拒绝时中断且允许重新开始，不把文件错误当作工程丢失', async () => {
    const { page, video: a } = await openSequence()
    await toB(page, a)
    vi.mocked(a.play).mockRejectedValueOnce(new Error('NotAllowedError'))
    await metadata(page, 8)
    expect(page.text()).toContain('成片预览未能继续：NotAllowedError')
    expect(page.text()).not.toContain('停止成片预览')
    expect(page.get('.project-toolbar').text()).toContain('已保存')
    expect(actionButton(page, '预览成片').attributes('disabled')).toBeUndefined()
  })
  it('seek超时会停止而非继续播放，编辑范围不受影响', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const { page, video: a } = await openSequence()
      await toB(page, a)
      await metadata(page, 8, true)
      await vi.advanceTimersByTimeAsync(15000); await flushPromises()
      expect(page.text()).toContain('定位视频区间超时')
      expect(page.text()).not.toContain('停止成片预览')
      expect(a.play).toHaveBeenCalledTimes(1)
      expect(clipLabels(page)[1]).toBe('片段2：2.00～5.00秒')
    } finally { vi.useRealTimers() }
  })
  it('预览后编辑仍只产生原有的一条历史，撤销能恢复预览前范围', async () => {
    const { page, video: a } = await openSequence()
    a.currentTime = 2
    await clickAction(page, '将当前位置设为起点')
    await start(page)
    await stop(page)
    await clickAction(page, '撤销编辑')
    expectRange(page, '1.00', '3.00', '2.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.get('.project-toolbar').text()).toContain('已保存')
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
    expect(video.pause).toHaveBeenCalled()
    expect(video.getAttribute('src')).toBeNull()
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
    expect(video.pause).toHaveBeenCalled()
    expect(video.getAttribute('src')).toBeNull()
    expect(video.load).toHaveBeenCalled()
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

function prepareTimelineScrub(page: VueWrapper, width = 400) {
  const timeline = page.get('.timeline-body')
  vi.spyOn(timeline.element, 'getBoundingClientRect').mockReturnValue({ left: 100, width } as DOMRect)
  let captured: number | null = null
  const capture = vi.fn<(id: number) => void>(id => { captured = id })
  const release = vi.fn<() => void>(() => { captured = null })
  Object.defineProperties(timeline.element, {
    setPointerCapture: { configurable: true, value: capture },
    hasPointerCapture: { configurable: true, value: (id: number) => captured === id },
    releasePointerCapture: { configurable: true, value: release },
  })
  return { timeline, capture, release }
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
    prepareTimelineScrub(page, 500)
    await pointer(timeline, 'pointerdown', 400)
    await pointer({ element: window }, 'pointerup', 400)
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

function trimReply(snapshot: EditorSnapshot, start = 1, end = 4): EditorAgentReply {
  return {
    snapshot, message: '建议保留1到4秒，确认后才会应用。',
    proposal: { kind: 'trim_video', range: { start, end }, call: { id: 'call-trim-1', type: 'function',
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

describe('Agent固定成片裁剪加字幕', () => {
  function replyCombined(range: { start: number; end: number }, subtitle = { text: '小猫出发了', start: 0, end: 2 }) {
    vi.mocked(requestEditorProposal).mockImplementationOnce(async ({ snapshot }) => ({ snapshot, message: '固定两步等待确认', proposal: {
      kind: 'trim_project_with_subtitle', range, subtitle,
      call: { id: 'combo-page', type: 'function', function: { name: 'trim_project_with_subtitle', arguments: JSON.stringify({ ...range, subtitle, message: '等待确认' }) } },
    } }))
  }
  it.each([false, true])('组合保持一次提交/撤销，完整范围%j也因新增字幕增加版本；元数据事件不清回执', async whole => {
    const { page } = await openEditor()
    const range = whole ? { start: 0, end: 5 } : { start: 1, end: 4 }
    replyCombined(range); await askTrim(page)
    expect(page.get('.agent-combined-steps').text()).toContain('裁剪后新成片 0.00 ～ 2.00 秒')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await agentAction(page, '应用建议')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(page.findAllComponents(TimelineThumbnails)[0]!.props()).toMatchObject({ sourceStart: range.start, sourceEnd: range.end })
    const request = vi.mocked(summarizeEditorResult).mock.calls[0]![0]
    expect(request.result).toMatchObject({ status: 'applied', revision: request.snapshot.revision + 1,
      duration: range.end - range.start, subtitleCount: 1, subtitle: { text: '小猫出发了', start: 0, end: 2 } })
    await page.get('.preview-video').trigger('loadedmetadata'); await flushPromises()
    expect(page.find('.agent-trim-proposal').exists()).toBe(true)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(page.findAllComponents(TimelineThumbnails)[0]!.props()).toMatchObject({ sourceStart: 0, sourceEnd: 5 })
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑'); expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(summarizeEditorResult).toHaveBeenCalledOnce()
    vi.mocked(saveEditorProject).mockImplementationOnce(async body => ({ id: 'combined-saved', version: 1, ...body }))
    await page.get('.save-button').trigger('click'); await flushPromises()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot).toMatchObject({ clips: [{ sourceStart: range.start, sourceEnd: range.end }], subtitles: [{ text: '小猫出发了', start: 0, end: 2 }] })
  })
  it('名义8秒裁后实际仅2秒，新增3～4秒字幕失败，工程/保存/历史都不变', async () => {
    routeState.current!.params = { projectId: 'blank-tail' }
    vi.mocked(getEditorProject).mockResolvedValueOnce({ id: 'blank-tail', name: '有空白', version: 1, snapshot: {
      assetId: 'asset-1', clips: [{ id: 'v', assetId: 'asset-1', sourceStart: 0, sourceEnd: 2, volume: .35 }], selectedClipId: 'v', subtitles: [],
      audioClips: [{ id: 'm', assetId: 'music', name: '音乐', duration: 5, volume: .5, start: 10, sourceStart: 0, sourceEnd: 2 }],
    } })
    const { page } = await openEditor()
    replyCombined({ start: 0, end: 8 }, { text: '超出实际内容', start: 3, end: 4 }); await askTrim(page)
    await agentAction(page, '应用建议')
    expect(page.get('.agent-trim-proposal').text()).toContain('尚未应用')
    expect(page.text()).toContain('组合修改未应用')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(page.findAllComponents(TimelineThumbnails)[0]!.props()).toMatchObject({ sourceStart: 0, sourceEnd: 2 })
    expect(page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
})

describe('Agent建议、确认与人工编辑共用历史', () => {
  beforeEach(() => {
    vi.mocked(requestEditorProposal).mockImplementation(async input => trimReply(input.snapshot))
  })

  it('导出窗口持有独立片段副本，打开/关闭不编辑工程且窗口期间禁用内容手势', async () => {
    const { page } = await openEditor()
    await page.get('.export-button').trigger('click')
    const dialog = page.getComponent({ name: 'ProjectExport' })
    expect(dialog.props('snapshot').clips).toEqual([{ id: expect.any(String), assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 }])
    expect(dialog.text()).toContain('中文字幕、视频原声和背景音乐')
    expect(page.get('.inspector-start').attributes('disabled')).toBeDefined()
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await dialog.findAll('button').find(button => button.text() === '关闭')!.trigger('click')
    expect(page.find('.video-export-dialog').exists()).toBe(false)
    expect(page.get('.inspector-start').attributes('disabled')).toBeUndefined()
    expectRange(page, '0.00', '5.00', '5.00')
    expect(requestEditorProposal).not.toHaveBeenCalled()
  })

  it('显示澄清问答和继续补充入口，手动编辑清空旧上下文但保留新输入', async () => {
    vi.mocked(requestEditorProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '字幕写什么？', proposal: null }))
    const { page, video } = await openEditor()
    await askTrim(page)
    expect(page.get('.agent-clarifications').text()).toContain('字幕写什么？')
    expect(page.get('.agent-trim-form button').text()).toBe('继续补充')
    expect((page.get('#trim-instruction').element as HTMLTextAreaElement).value).toBe('')
    await page.get('#trim-instruction').setValue('刚写的新内容')
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点')
    expect(page.find('.agent-clarifications').exists()).toBe(false)
    expect((page.get('#trim-instruction').element as HTMLTextAreaElement).value).toBe('刚写的新内容')
    await askTrim(page)
    expect(vi.mocked(requestEditorProposal).mock.calls[1]![0].history).toEqual([])
  })

  it('四轮后明确提示并停止提交，重新开始清空问答且不改工程历史', async () => {
    vi.mocked(requestEditorProposal).mockImplementation(async ({ snapshot }) => ({ snapshot, message: '请补充', proposal: null }))
    const { page } = await openEditor()
    for (let i = 0; i < 4; i++) await askTrim(page)
    expect(page.get('.agent-clarifications').text()).toContain('已达到4轮澄清')
    expect(page.get('.agent-trim-form button').attributes('disabled')).toBeDefined()
    await page.get('.agent-clarifications button').trigger('click')
    expect(page.find('.agent-clarifications').exists()).toBe(false)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('建议和预览不改正式范围，预览按建议终点停止，不增加撤销记录', async () => {
    const { page, video } = await openEditor()
    await askTrim(page)
    expectRange(page, '0.00', '5.00', '5.00')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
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
    expect(summarizeEditorResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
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
    expect(requestEditorProposal).toHaveBeenCalledTimes(1)
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(page.get('video').attributes('src')).toBe('/api/assets/asset-1/file')
  })

  it('等待建议期间手动修改又撤销，即使范围相同，旧建议仍因版本变化而过期', async () => {
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    vi.mocked(requestEditorProposal).mockImplementation(input => {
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
    expect(summarizeEditorResult).not.toHaveBeenCalled()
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
    vi.mocked(requestEditorProposal).mockImplementation(async input => trimReply(input.snapshot, 0, 5))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).toHaveBeenCalledWith(expect.objectContaining({
      result: { status: 'unchanged', range: { start: 0, end: 5 }, revision: 1 },
    }), expect.any(AbortSignal))
  })

  it('模型只澄清时没有应用入口；请求失败保留用户输入', async () => {
    vi.mocked(requestEditorProposal).mockImplementationOnce(async input => ({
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
    // 运行时非法响应由shared/api入口拒绝，组件消费的是该入口的失败结果。
    vi.mocked(requestEditorProposal).mockRejectedValue(new Error('模型编辑区间无效'))
    const { page } = await openEditor()
    await askTrim(page)
    expect(page.text()).toContain('区间无效')
    expect(page.find('.agent-trim-actions').exists()).toBe(false)
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('应用结果总结失败不回滚裁剪，仍可撤销，不自动重试模型', async () => {
    vi.mocked(summarizeEditorResult).mockRejectedValueOnce(new Error('总结超时'))
    const { page } = await openEditor()
    await askTrim(page)
    await agentAction(page, '应用建议')
    expect(page.text()).toContain('裁剪已应用，仍可撤销')
    expectRange(page, '1.00', '4.00', '3.00')
    await clickAction(page, '撤销编辑')
    expectRange(page, '0.00', '5.00', '5.00')
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
  })

  it('结果总结未返回时，重复应用不会重复记录；晚到说明不覆盖后续人工修改', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeEditorResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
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
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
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
    expect(summarizeEditorResult).not.toHaveBeenCalled()
    await pointer(start, 'pointercancel', 150)
    expect(page.text()).not.toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expectRange(page, '1.00', '4.00', '3.00')
  })

  it('媒体错误后忽略晚到建议，不能隐式应用', async () => {
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementation((input, currentSignal) => {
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
    expect(summarizeEditorResult).not.toHaveBeenCalled()
    page.unmount(); wrapper = undefined
  })

  it('卸载页面后中止接收，晚到结果不会调用执行反馈', async () => {
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementation((input, currentSignal) => {
      snapshot = input.snapshot; signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    const { page } = await openEditor()
    await askTrim(page)
    page.unmount(); wrapper = undefined
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot))
    await flushPromises()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('同一页面切换素材后取消旧建议，晚到响应不进入新素材', async () => {
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementation((input, currentSignal) => {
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
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('请求新建议时清理旧总结，旧总结晚到不能清空或覆盖新回复', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeEditorResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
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

describe('Agent成片范围裁剪', () => {
  function saved(): EditorProject {
    return { id: 'project-trim', name: '成片裁剪工程', version: 1, snapshot: {
      assetId: 'asset-1', assets: [{ id: 'asset-1', name: 'A', duration: 5.04 }, { id: 'asset-2', name: 'B', duration: 5.04 }],
      clips: [ { id: 'a', assetId: 'asset-1', sourceStart: 0, sourceEnd: 5.04 },
        { id: 'b', assetId: 'asset-2', sourceStart: 0, sourceEnd: 5.04 } ], selectedClipId: 'a',
      subtitles: [{ id: 's', text: '字幕', start: .5, end: 10, fontSize: 36, color: '#ffffff' }],
      audioClips: [{ id: 'm', assetId: 'music', name: '音乐', duration: 300, volume: .5, start: 0, sourceStart: 20, sourceEnd: 30.08 }],
    } }
  }
  async function open(project = saved()) {
    routeState.current!.params = { projectId: project.id }
    vi.mocked(getEditorProject).mockResolvedValueOnce(project)
    return openEditor(5.04)
  }
  async function ask(page: VueWrapper, start = 1, end = 9) {
    vi.mocked(requestEditorProposal).mockImplementationOnce(async ({ snapshot }) => ({ snapshot, message: '确认后同步截取三轨',
      proposal: { kind: 'trim_project', range: { start, end }, call: { id: 'call-project', type: 'function',
        function: { name: 'trim_project', arguments: JSON.stringify({ start, end, message: '等待确认' }) } } },
    }))
    await page.get('#trim-instruction').setValue(`保留成片第${start}到${end}秒`)
    await page.get('.agent-trim-form').trigger('submit'); await flushPromises()
  }
  const sourceRanges = (page: VueWrapper) => page.findAllComponents(TimelineThumbnails).map(c => [c.props('sourceStart'), c.props('sourceEnd')])

  it('显示成片建议而不是单素材范围，确认前不改三轨，也不提供误导性的单素材预览', async () => {
    const { page } = await open()
    await ask(page)
    expect(page.get('.agent-trim-proposal').text()).toContain('原成片时长：10.08 秒')
    expect(page.get('.agent-trim-proposal').text()).toContain('保留成片范围：1.00 ～ 9.00 秒')
    expect(page.get('.agent-trim-proposal').text()).toContain('字幕和音乐一起截取并前移')
    expect(page.findAll('.agent-trim-actions button').map(b => b.text())).toEqual(['应用建议', '放弃建议'])
    expect(sourceRanges(page)).toEqual([[0, 5.04], [0, 5.04]])
    expect(page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
  it('跨片段裁到8秒，三轨一次撤销/重做，连点不重复提交或请求模型', async () => {
    const { page } = await open(); await ask(page)
    const apply = page.findAll('.agent-trim-actions button').find(b => b.text() === '应用建议')!
    await agentAction(page, '应用建议'); await apply.trigger('click'); await flushPromises()
    expect(sourceRanges(page)[0]).toEqual([1, 5.04])
    expect(sourceRanges(page)[1]![1]).toBeCloseTo(3.96)
    expect(page.findComponent(BackgroundAudio).props('clips')[0]).toMatchObject({ id: 'm', start: 0, sourceStart: 21, sourceEnd: 29, volume: .5 })
    expect(page.findComponent(BackgroundAudio).props('projectDuration')).toBeCloseTo(8)
    const receipt = vi.mocked(summarizeEditorResult).mock.calls[0]![0]
    expect(receipt).toMatchObject({ call: { id: 'call-project' }, result: {
      status: 'applied', range: { start: 1, end: 9 }, duration: 8,
      videoClipCount: 2, subtitleCount: 1, audioClipCount: 1, revision: receipt.snapshot.revision + 1,
    } })
    await clickAction(page, '撤销编辑')
    expect(sourceRanges(page)).toEqual([[0, 5.04], [0, 5.04]])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(page.get('.save-status').text()).toBe('已保存')
    await clickAction(page, '重做编辑')
    expect(sourceRanges(page)[0]).toEqual([1, 5.04])
    expect(requestEditorProposal).toHaveBeenCalledTimes(1)
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
  })
  it('裁掉当前素材后自动切到B，元数据不能清掉应用回执，保存并重开恢复三轨', async () => {
    const { page } = await open(); await ask(page, 6, 9); await agentAction(page, '应用建议')
    expect(page.get('.preview-video').attributes('src')).toBe('/api/assets/asset-2/file')
    // 切源后Vue创建了新的video节点，jsdom不会替它读取真实媒体元数据。
    Object.defineProperty(page.get('.preview-video').element, 'duration', { configurable: true, value: 5.04 })
    await page.get('.preview-video').trigger('loadedmetadata'); await flushPromises()
    expect(page.get('.agent-trim-proposal').text()).toContain('这条建议已处理')
    expect(page.get('.agent-trim-proposal').text()).not.toContain('此后编辑状态已发生变化')
    expect(sourceRanges(page)).toHaveLength(1)
    expect(sourceRanges(page)[0]![0]).toBeCloseTo(.96)
    expect(page.get('.preview-video').element).toHaveProperty('currentTime', .96)
    vi.mocked(saveEditorProject).mockImplementationOnce(async input => ({ id: 'project-trim', version: 2, ...input }))
    await page.get('.save-button').trigger('click'); await flushPromises()
    const submitted = vi.mocked(saveEditorProject).mock.calls[0]![0]
    expect(submitted.snapshot.selectedClipId).toBe('b')
    expect(submitted.snapshot.subtitles).toEqual([{ id: 's', text: '字幕', start: 0, end: 3, fontSize: 36, color: '#ffffff' }])
    expect(submitted.snapshot.audioClips![0]).toMatchObject({ sourceStart: 26, sourceEnd: 29, start: 0 })
    const expectedRanges = sourceRanges(page)
    page.unmount()
    const { page: restored } = await open({ id: 'project-trim', version: 2, ...submitted })
    expect(sourceRanges(restored)).toEqual(expectedRanges)
    expect(restored.get('.save-status').text()).toBe('已保存')
    expect(restored.findComponent(BackgroundAudio).props('projectDuration')).toBeCloseTo(3)
  })
  it('保留纯音频部分时删除视频引用但保留资产，结果反馈和一次撤销仍然可用', async () => {
    const project = saved(); project.snapshot.audioClips![0]!.sourceEnd = 40
    const { page } = await open(project); await ask(page, 12, 15); await agentAction(page, '应用建议')
    expect(page.findAll('.video-clip')).toHaveLength(0)
    expect(page.findAll('.project-asset')).toHaveLength(2)
    expect(page.get('.agent-trim-proposal').text()).toContain('这条建议已处理')
    expect(page.get('.agent-trim-proposal').text()).not.toContain('此后编辑状态已发生变化')
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
    expect(vi.mocked(summarizeEditorResult).mock.calls[0]![0].result).toMatchObject({ videoClipCount: 0, subtitleCount: 0, audioClipCount: 1, duration: 3 })
    await clickAction(page, '撤销编辑'); await flushPromises()
    expect(page.findAll('.video-clip')).toHaveLength(2)
  })
  it('完整范围不提交历史，结果标为unchanged', async () => {
    const { page } = await open(); await ask(page, 0, 10.08); await agentAction(page, '应用建议')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    const receipt = vi.mocked(summarizeEditorResult).mock.calls[0]![0]
    expect(receipt.result).toMatchObject({ status: 'unchanged', duration: 10.08, revision: receipt.snapshot.revision })
    expect(page.get('.save-status').text()).toBe('已保存')
  })
  it('完全空白的保留范围不删空工程、不提交历史，也不报告应用成功', async () => {
    const project = saved()
    project.snapshot.clips.pop(); project.snapshot.subtitles = []
    project.snapshot.audioClips![0]!.start = 10
    const { page } = await open(project); await ask(page, 6, 9); await agentAction(page, '应用建议')
    expect(page.text()).toContain('所选范围没有可保留内容')
    expect(sourceRanges(page)).toEqual([[0, 5.04]])
    expect(page.findComponent(BackgroundAudio).props('clips')[0]!.start).toBe(10)
    expect(page.get('.save-status').text()).toBe('已保存')
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
  it('等待后手工修改又撤销，旧成片建议不能覆盖新版本', async () => {
    const { page, video } = await open(); await ask(page)
    video.currentTime = .5; await clickAction(page, '将当前位置设为起点'); await clickAction(page, '撤销编辑')
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expect(sourceRanges(page)).toEqual([[0, 5.04], [0, 5.04]])
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })
  it('说明请求失败不回滚三轨，不自动重新执行', async () => {
    vi.mocked(summarizeEditorResult).mockRejectedValueOnce(new Error('超时'))
    const { page } = await open(); await ask(page); await agentAction(page, '应用建议')
    expect(page.text()).toContain('裁剪已应用，仍可撤销')
    expect(sourceRanges(page)[0]).toEqual([1, 5.04])
    await clickAction(page, '撤销编辑')
    expect(sourceRanges(page)).toEqual([[0, 5.04], [0, 5.04]])
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
  })
  it('切点不足0.1秒的保留段，元数据校验不误报为损坏工程', async () => {
    const { page } = await open(); await ask(page, 5, 6); await agentAction(page, '应用建议')
    await page.get('.preview-video').trigger('loadedmetadata')
    expect(page.text()).not.toContain('保存的片段超出当前素材范围')
    expect(sourceRanges(page)[0]).toEqual([5, 5.04])
  })
})

describe('Agent新增字幕与人工编辑共用入口', () => {
  function subtitleReply(snapshot: EditorSnapshot, start = 1, end = 3): EditorAgentReply {
    const subtitle = { text: '今天也要开心', start, end }
    return { snapshot, message: '确认后添加字幕', proposal: { kind: 'add_subtitle', subtitle,
      call: { id: 'call-subtitle-1', type: 'function', function: { name: 'add_subtitle',
        arguments: JSON.stringify({ ...subtitle, message: '等待确认' }) } } } }
  }
  async function askSubtitle(page: VueWrapper) {
    await page.get('#trim-instruction').setValue('在成片1到3秒添加字幕：今天也要开心')
    await page.get('.agent-trim-form').trigger('submit')
    await flushPromises()
  }
  beforeEach(() => {
    vi.mocked(requestEditorProposal).mockImplementation(async input => subtitleReply(input.snapshot))
    vi.mocked(summarizeEditorResult).mockResolvedValue('编辑器报告已添加字幕，可撤销。')
  })

  it('建议只显示文案与成片时间，确认前不创建字幕或历史，也不冒充区间预览', async () => {
    const { page } = await openEditor()
    await askSubtitle(page)
    expect(page.get('.agent-trim-proposal').text()).toContain('添加字幕建议')
    expect(page.get('.agent-trim-proposal').text()).toContain('成片时间：1.00 ～ 3.00 秒')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(page.findAll('.agent-trim-actions button').map(b => b.text())).toEqual(['应用建议', '放弃建议'])
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
    expectRange(page, '0.00', '5.00', '5.00')
  })

  it('确认创建真实字幕ID/默认样式，消费建议防连点，一次撤销与重做不再调用模型', async () => {
    const { page } = await openEditor()
    await askSubtitle(page)
    const apply = page.findAll('.agent-trim-actions button').find(b => b.text() === '应用建议')!
    await agentAction(page, '应用建议')
    await apply.trigger('click'); await flushPromises()
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '今天也要开心')
    expect(page.get('.subtitle-size').element).toHaveProperty('value', '36')
    expect(page.get('.subtitle-color').element).toHaveProperty('value', '#ffffff')
    expect(page.findComponent(TimelineThumbnails).props()).toEqual({ assetId: 'asset-1', sourceStart: 0, sourceEnd: 5 })
    expect(summarizeEditorResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      call: expect.objectContaining({ id: 'call-subtitle-1' }),
      result: { status: 'applied', revision: 2, subtitle: {
        id: expect.any(String), text: '今天也要开心', start: 1, end: 3, fontSize: 36, color: '#ffffff',
      } },
    }), expect.any(AbortSignal))
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    await clickAction(page, '重做编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    expect(requestEditorProposal).toHaveBeenCalledTimes(1)
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
  })

  it('Agent字幕进入原保存JSON，重做沿用原ID而非再创建字幕', async () => {
    const { page } = await openEditor()
    await askSubtitle(page); await agentAction(page, '应用建议')
    const result = vi.mocked(summarizeEditorResult).mock.calls[0]![0].result
    if (!('subtitle' in result)) throw new Error('应为字幕回执')
    await clickAction(page, '撤销编辑'); await clickAction(page, '重做编辑')
    vi.mocked(saveEditorProject).mockImplementation(async input => ({ id: 'p-ai', ...input, version: 1 }))
    await page.get('.save-button').trigger('click'); await flushPromises()
    expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.subtitles).toEqual([result.subtitle])
    expect(page.get('.save-status').text()).toBe('已保存')
  })

  it('等待期间人工修改再撤销，即使内容回来也不能使用旧字幕建议', async () => {
    let finish!: (reply: EditorAgentReply) => void
    let captured!: EditorSnapshot
    vi.mocked(requestEditorProposal).mockImplementation(input => {
      captured = input.snapshot
      return new Promise(resolve => { finish = resolve })
    })
    const { page, video } = await openEditor()
    await askSubtitle(page)
    video.currentTime = 1
    await clickAction(page, '将当前位置设为起点'); await clickAction(page, '撤销编辑')
    finish(subtitleReply(captured)); await flushPromises()
    expect(page.text()).toContain('旧建议已过期')
    await agentAction(page, '应用建议')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('放弃字幕建议不改作品，不增加历史', async () => {
    const { page } = await openEditor()
    await askSubtitle(page); await agentAction(page, '放弃建议')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(actionButton(page, '撤销编辑').attributes('disabled')).toBeDefined()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('结果说明失败保留已经添加的字幕，仍可撤销且不自动重试', async () => {
    vi.mocked(summarizeEditorResult).mockRejectedValueOnce(new Error('说明超时'))
    const { page } = await openEditor()
    await askSubtitle(page); await agentAction(page, '应用建议')
    expect(page.text()).toContain('字幕已添加，仍可撤销')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
    expect(summarizeEditorResult).toHaveBeenCalledTimes(1)
  })

  it('选中已有字幕时也可请求新增，工具上下文不能把选择说成视频', async () => {
    const { page } = await openEditor()
    await clickAction(page, '添加字幕')
    await askSubtitle(page)
    expect(vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot).toMatchObject({
      selection: 'subtitle', timeline: { duration: 5, subtitleCount: 1 },
    })
    await agentAction(page, '应用建议')
    expect(page.findAll('.subtitle-clip')).toHaveLength(2)
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(1)
  })

  it('成片有12秒音乐而视频仅5秒时，字幕8～10秒仍可应用', async () => {
    const { page } = await openEditor()
    vi.mocked(readAssetDuration).mockResolvedValueOnce(12)
    const input = page.get('.upload-audio input')
    Object.defineProperty(input.element, 'files', { value: [new File(['wav'], 'test.wav', { type: 'audio/wav' })] })
    await input.trigger('change'); await flushPromises()
    vi.mocked(requestEditorProposal).mockImplementationOnce(async input => subtitleReply(input.snapshot, 8, 10))
    await askSubtitle(page)
    expect(vi.mocked(requestEditorProposal).mock.calls[0]![0].snapshot).toMatchObject({ duration: 5, timeline: { duration: 12 }, selection: 'audio' })
    await agentAction(page, '应用建议')
    expect(page.get('.subtitle-start').element).toHaveProperty('value', '8.00')
    expect(page.get('.subtitle-end').element).toHaveProperty('value', '10.00')
    expect(page.findAll('.video-clip')).toHaveLength(1)
  })

  it('迟到说明不能覆盖人工改字，回执仍代表那次应用而非最新状态', async () => {
    let finish!: (text: string) => void
    vi.mocked(summarizeEditorResult).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const { page } = await openEditor()
    await askSubtitle(page); await agentAction(page, '应用建议')
    await page.get('.subtitle-content').setValue('我手动改成的新文案')
    finish('那次添加了今天也要开心'); await flushPromises()
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '我手动改成的新文案')
    expect(page.text()).toContain('只记录那次应用的结果')
    await clickAction(page, '撤销编辑')
    expect(page.get('.subtitle-content').element).toHaveProperty('value', '今天也要开心')
    await clickAction(page, '撤销编辑')
    expect(page.findAll('.subtitle-clip')).toHaveLength(0)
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

// 从轨道悬停提示检查源范围，不依赖组件内部状态。
function clipLabels(page: VueWrapper) {
  return page.findAll('.video-clip').map(item => item.attributes('title')!.replace(/\s/g, ''))
}

// 删除重复列表后，选择片段改走实际轨道入口。
async function selectTrackClip(page: VueWrapper, index: number) {
  const { clip } = prepareClipReorder(page, index)
  if (page.findAll('.video-clip').length > 1) {
    await pointer(clip, 'pointerdown', 100)
    await pointer({ element: window }, 'pointerup', 100)
  } else {
    await clip.trigger('click', { clientX: 100 })
  }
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

    await selectTrackClip(page, 1)
    expectRange(page, '2.00', '5.00', '3.00')
    expect(video.currentTime).toBe(2)
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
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
    expect(requestEditorProposal).not.toHaveBeenCalled()
    expect(summarizeEditorResult).not.toHaveBeenCalled()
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
    await selectTrackClip(page, 1)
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
    await pointer(page.findAll('.video-clip')[1]!, 'pointerdown', 400, { pointerId: 2 })
    await page.findAll('.video-clip')[1]!.trigger('click', { clientX: 400 })
    expect(page.findAll('.video-clip')[0]!.classes()).toContain('is-selected')
    await pointer(start, 'pointercancel', 150)
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
  })

  it('切换片段中止接收旧建议，忽略即使网络替身仍返回的迟到响应', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementationOnce((input, currentSignal) => {
      snapshot = input.snapshot
      signal = currentSignal
      return new Promise(resolve => { finish = resolve })
    })
    await askTrim(page)
    await selectTrackClip(page, 1)
    expect(signal.aborted).toBe(true)
    finish(trimReply(snapshot, 0.5, 1.5))
    await flushPromises()
    expectRange(page, '2.00', '5.00', '3.00')
    expect(page.find('.agent-trim-proposal').exists()).toBe(false)
    expect(page.find('.agent-trim-message').exists()).toBe(false)
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('切换片段清除已返回建议，旧按钮回调也不能应用到新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    vi.mocked(requestEditorProposal).mockImplementationOnce(async input => trimReply(input.snapshot, 0.5, 1.5))
    await askTrim(page)
    const oldApply = page.findAll('.agent-trim-actions button').find(item => item.text() === '应用建议')!
    await selectTrackClip(page, 1)
    await oldApply.trigger('click')
    expectRange(page, '2.00', '5.00', '3.00')
    expect(clipLabels(page)).toEqual(['片段1：0.00～2.00秒', '片段2：2.00～5.00秒'])
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it.each([false, true])('撤销分割移除请求目标后，不展示迟到回复（含工具：%s）', async hasTool => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await selectTrackClip(page, 1)
    let finish!: (value: EditorAgentReply) => void
    let snapshot!: EditorSnapshot
    let signal!: AbortSignal
    vi.mocked(requestEditorProposal).mockImplementationOnce((input, currentSignal) => {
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
    expect(summarizeEditorResult).not.toHaveBeenCalled()
  })

  it('撤销移除请求目标后，迟到的请求错误也不进入新片段', async () => {
    const { page, video } = await openEditor()
    video.currentTime = 2
    await clickAction(page, '分割')
    await selectTrackClip(page, 1)
    let reject!: (reason: Error) => void
    vi.mocked(requestEditorProposal).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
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
  await selectTrackClip(result.page, 1)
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
    expect(page.findAll('.video-clip')[index]!.classes()).toContain('is-selected')
    expect(parseFloat((page.get('.timeline-playhead').element as HTMLElement).style.left))
      .toBeCloseTo(percent)
    expect(requestEditorProposal).not.toHaveBeenCalled()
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
  await selectTrackClip(result.page, 1)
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
    expect(page.findAll('.video-clip')[0]!.classes()).toContain('is-selected')
    expect(actionButton(page, '前移').attributes('disabled')).toBeDefined()
    prepareClipReorder(page, 0)
    await page.get('.timeline-body').trigger('click', { clientX: 200 })
    expect(video.currentTime).toBe(0)
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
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
    await selectTrackClip(page, 0)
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
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    video.currentTime = 5
    paused = true
    ended = true
    await page.get('video').trigger('pause')
    expect(page.text()).toContain('停止成片预览')
    await page.get('video').trigger('ended')
    expect(video.currentTime).toBe(0)
    expect(video.play).toHaveBeenCalledTimes(3)
    expect(page.findAll('.video-clip')[2]!.classes()).toContain('is-selected')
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
    expect(page.findAll('.video-clip')[2]!.classes()).toContain('is-selected')
    expect(page.find('.clip-insert-marker').exists()).toBe(false)
    expect(releasePointerCapture).toHaveBeenCalledTimes(1)
    await clickAction(page, '撤销编辑')
    expect(clipLabels(page)).toEqual(threeClipLabels)
    expect(page.findAll('.video-clip')[0]!.classes()).toContain('is-selected')
    await clickAction(page, '重做编辑')
    expect(clipLabels(page)[2]).toBe('片段3：0.00～2.00秒')
    expect(uuid).toHaveBeenCalledTimes(3)
    expect(video.duration).toBe(5)
    expect(getVideoTask).toHaveBeenCalledTimes(1)
    expect(requestEditorProposal).not.toHaveBeenCalled()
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
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
  })

  it('排序与裁剪、按钮、撤销、播放和AI提交互斥，取消后恢复可用', async () => {
    const { page } = await openThreeClips()
    await page.get('#trim-instruction').setValue('保留2到2.5秒')
    const { clip } = prepareClipReorder(page, 1)
    const { start } = prepareHandles(page)
    await pointer(clip, 'pointerdown', 350)
    expect(page.findAll('.trim-actions button').every(button => button.attributes('disabled') !== undefined)).toBe(true)
    await pointer(page.findAll('.video-clip')[0]!, 'pointerdown', 150, { pointerId: 2 })
    await page.findAll('.video-clip')[0]!.trigger('click', { clientX: 150 })
    expect(page.findAll('.video-clip')[1]!.classes()).toContain('is-selected')
    expect(page.get('#trim-instruction').attributes('disabled')).toBeDefined()
    expect(page.get('video').attributes('controls')).toBeUndefined()
    await page.get('.agent-trim-form').trigger('submit')
    expect(requestEditorProposal).not.toHaveBeenCalled()
    await pointer(start, 'pointerdown', 350)
    expect(page.text()).not.toContain('松手确认')
    await pointer({ element: window }, 'pointercancel', 350)
    expect(actionButton(page, '前移').attributes('disabled')).toBeUndefined()
    expect(page.get('video').attributes('controls')).toBeUndefined()
    expect(page.get('.preview-play-toggle').attributes('disabled')).toBeUndefined()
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
    // 删除/历史属于工程操作，可以显示；依赖真实时长的裁剪仍不可操作。
    expect(wrapper.findAll('.trim-actions button').some(b => b.text() === '将当前位置设为起点')).toBe(false)
    expect(actionButton(wrapper, '删除片段').attributes('disabled')).toBeDefined()
    expect(actionButton(wrapper, '撤销编辑').attributes('disabled')).toBeDefined()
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
