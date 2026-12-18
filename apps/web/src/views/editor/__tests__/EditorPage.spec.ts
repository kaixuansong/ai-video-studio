import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import EditorPage from '../EditorPage.vue'
import LazyProjectPreview from '../LazyProjectPreview.vue'
import { deleteEditorProject, getEditorProject, getEditorProjectList, saveEditorProject, type EditorProject } from '@/shared/api/editorProjects'
import { getVideoTask } from '@/shared/api/videoTasks'
import { uploadEditorVideo } from '@/shared/api/assets'
import { readAssetMetadata, readAssetDuration } from '../assetMetadata'

// 验证编辑器与预览的契约；真实解码由小范围Edge脚本检查。
vi.mock('../LazyProjectPreview.vue', async () => {
  const { defineComponent, onMounted, h } = await import('vue')
  return { default: defineComponent({
    props: ['snapshot', 'start', 'autoplay', 'temporary', 'resources', 'subtitles', 'editableSubtitles', 'selectedSubtitleId', 'subtitleEditingDisabled'],
    emits: ['time', 'status', 'retry', 'stop-range', 'finish-range', 'select-subtitle', 'subtitle-position-draft', 'move-subtitle'],
    setup(props, { emit, expose }) {
      let playing = false
      const status = () => emit('status', { ready: true, playing, seeking: false, preparing: false })
      const toggle = () => { playing = !playing; status() }
      const pause = () => { playing = false; status() }
      expose({ toggle, pause, seek: (time: number) => { pause(); emit('time', time) } })
      onMounted(() => { emit('time', props.start); playing = !!props.autoplay; status() })
      return () => h('div', { class: 'preview-stub' })
    },
  }) }
})
vi.mock('../AssetThumbnail.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../TimelineThumbnails.vue', () => ({ default: { template: '<div />' } }))
vi.mock('../EditorGenerations.vue', () => ({ default: { props: ['projectId', 'existingIds', 'refreshKey'], template: '<div />' } }))
vi.mock('../SourceVideoPreview.vue', () => ({ default: { props: ['assetId'], template: '<div class="source-stub" />' } }))
vi.mock('../assetMetadata', () => ({ readAssetMetadata: vi.fn(), readAssetDuration: vi.fn() }))
vi.mock('@/shared/api/videoTasks', () => ({ getVideoTask: vi.fn() }))
vi.mock('@/shared/api/assets', async original => ({
  ...await original<typeof import('@/shared/api/assets')>(), uploadEditorVideo: vi.fn(),
}))
vi.mock('@/shared/api/editorProjects', async original => ({
  ...await original<typeof import('@/shared/api/editorProjects')>(),
  getEditorProject: vi.fn(), getEditorProjectList: vi.fn(), saveEditorProject: vi.fn(), deleteEditorProject: vi.fn(),
}))
const routing = vi.hoisted(() => ({ route: null as { params: { projectId?: string; taskId?: string } } | null }))
vi.mock('vue-router', () => ({
  RouterLink: { template: '<a><slot /></a>' }, useRoute: () => routing.route,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), onBeforeRouteLeave: vi.fn(), onBeforeRouteUpdate: vi.fn(),
}))
let page: VueWrapper | undefined
const project = (): EditorProject => ({ id: 'p', name: '双素材工程', version: 1, snapshot: {
  assetId: 'a', assets: [{ id: 'a', name: 'A', duration: 5 }, { id: 'b', name: 'B', duration: 5 }],
  clips: [{ id: 'a1', assetId: 'a', sourceStart: 1, sourceEnd: 3 }, { id: 'b1', assetId: 'b', sourceStart: 0, sourceEnd: 3 }],
  selectedClipId: 'a1', subtitles: [], audioClips: [],
} })
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  setActivePinia(createPinia())
  routing.route = reactive({ params: { projectId: 'p' } })
  vi.mocked(getEditorProject).mockResolvedValue(project())
  vi.mocked(getEditorProjectList).mockResolvedValue([])
  vi.mocked(readAssetMetadata).mockResolvedValue({ duration: 5, width: 1280, height: 720 })
  vi.mocked(readAssetDuration).mockResolvedValue(5)
  vi.mocked(saveEditorProject).mockImplementation(async input => ({ id: 'p', version: 2, ...input }))
})
afterEach(() => { page?.unmount(); page = undefined; vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks() })
async function open() { page = mount(EditorPage); await flushPromises() }
function preview() { return page!.findComponent(LazyProjectPreview) }
async function action(title: string) { await page!.get(`[title="${title}"]`).trigger('click'); await flushPromises() }

it('删除其他项目必须确认，并使用目标项目的版本，不影响当前时间线', async () => {
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  vi.mocked(getEditorProjectList).mockResolvedValueOnce([{ id: 'other', name: '旧项目', version: 3, updatedAt: '2026-01-01' }])
  await open()
  const button = '[aria-label="删除项目：旧项目"]'
  await page!.get(button).trigger('click')
  expect(deleteEditorProject).not.toHaveBeenCalled()
  await page!.get(button).trigger('click')
  await flushPromises()
  expect(deleteEditorProject).toHaveBeenCalledWith('other', 3)
  expect(page!.find(button).exists()).toBe(false)
  expect(page!.findAll('.video-clip')).toHaveLength(2)
})

it('首次导入只添加素材；点加号才创建完整片段，撤销入轨不移除素材', async () => {
  routing.route!.params = {}
  vi.mocked(uploadEditorVideo).mockResolvedValueOnce({ id: 'uploaded' })
  await open()
  const input = page!.get<HTMLInputElement>('input[accept*="video/mp4"]')
  Object.defineProperty(input.element, 'files', { configurable: true, value: [new File(['video'], '成片.mp4', { type: 'video/mp4' })] })
  await input.trigger('change'); await flushPromises()
  expect(page!.findAll('.project-asset')).toHaveLength(1)
  expect(page!.findAll('.video-clip')).toHaveLength(0)
  await action('加入时间线')
  expect(preview().props('snapshot').clips).toMatchObject([{ assetId: 'uploaded', sourceStart: 0, sourceEnd: 5 }])
  await action('撤销编辑')
  expect(page!.findAll('.video-clip')).toHaveLength(0)
  expect(page!.findAll('.project-asset')).toHaveLength(1)
  expect(uploadEditorVideo).toHaveBeenCalledOnce()
})

it('移除未入轨的最后一份素材，关闭素材预览，可撤销和重做', async () => {
  const saved = project()
  saved.snapshot.assets = saved.snapshot.assets!.slice(0, 1)
  saved.snapshot.clips = []
  saved.snapshot.selectedClipId = null
  vi.mocked(getEditorProject).mockResolvedValueOnce(saved)
  await open()
  await action('预览素材：A')
  expect(page!.find('.source-stub').exists()).toBe(true)
  await action('从项目移除素材')
  expect(page!.find('.source-stub').exists()).toBe(false)
  expect(page!.find('.project-asset').exists()).toBe(false)
  await page!.get('.save-button').trigger('click'); await flushPromises()
  expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot).toMatchObject({
    assets: [], assetId: null, clips: [], selectedClipId: null,
  })
  await action('撤销编辑')
  expect(page!.get('.asset-name').text()).toBe('A')
  await action('重做编辑')
  expect(page!.find('.project-asset').exists()).toBe(false)
})

it('已入轨的素材先确认，一次移除所有引用，保留其他视频和字幕，撤销一次恢复', async () => {
  const saved = project()
  saved.snapshot.clips.push({ ...saved.snapshot.clips[0]!, id: 'a2' })
  saved.snapshot.subtitles = [{ id: 's', text: '保留', start: 0, end: 1, fontSize: 36, color: '#ffffff' }]
  vi.mocked(getEditorProject).mockResolvedValueOnce(saved)
  vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true))
  await open()
  await action('从项目移除素材')
  expect(window.confirm).toHaveBeenCalledWith(expect.stringContaining('2 个视频片段'))
  expect(preview().props('snapshot').clips).toHaveLength(3)
  await action('从项目移除素材')
  expect(page!.get('.asset-name').text()).toBe('B')
  await page!.get('.save-button').trigger('click'); await flushPromises()
  expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot).toMatchObject({
    assetId: 'b', assets: [{ id: 'b' }], clips: [{ id: 'b1' }], selectedClipId: 'b1', subtitles: [{ id: 's' }],
  })
  await action('撤销编辑')
  expect(page!.findAll('.project-asset')).toHaveLength(2)
  expect(preview().props('snapshot').clips).toEqual(saved.snapshot.clips)
})

function pointer(target: EventTarget, type: string, x: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, button: 0, isPrimary: true, clientX: x, clientY: 100 })
  target.dispatchEvent(event)
}
function preparePointer(element: Element) {
  Object.assign(element, { setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn() })
  vi.spyOn(page!.get('.timeline-body').element, 'getBoundingClientRect').mockReturnValue({ width: 1000, left: 0 } as DOMRect)
}

it('裁剪拖动不显示额外提示行，原范围提交和撤销保持', async () => {
  await open()
  const handle = page!.get('.trim-handle-start').element
  preparePointer(handle)
  pointer(handle, 'pointerdown', 100); await flushPromises()
  pointer(handle, 'pointermove', 200); await page!.vm.$nextTick()
  expect(page!.find('.timeline-feedback').exists()).toBe(false)
  pointer(handle, 'pointerup', 200); await flushPromises()
  expect(preview().props('snapshot').clips[0]!.sourceStart).toBeCloseTo(1.7)
  await action('撤销编辑'); expect(preview().props('snapshot').clips[0]!.sourceStart).toBe(1)
})
it.each(['move', 'end'] as const)('字幕%s可拖过视频结尾，无需音频；草稿不提交，松手可撤销和重做', async mode => {
  const saved = project()
  saved.snapshot.subtitles = [{ id: 's1', text: '片尾字幕', start: 4, end: 5, fontSize: 36, color: '#ffffff' }]
  vi.mocked(getEditorProject).mockResolvedValueOnce(saved)
  await open()
  await page!.get('.subtitle-clip').trigger('click')
  const handle = page!.get(mode === 'move' ? '.subtitle-body' : '.subtitle-handle-end').element
  preparePointer(handle)
  const videoStyle = page!.get('.video-clip').attributes('style')
  pointer(handle, 'pointerdown', 500)
  pointer(window, 'pointermove', 700); await page!.vm.$nextTick()
  // 1000px对应7秒显示轴（5秒成片+2秒留白），右移200px就是1.4秒。
  expect(preview().props('subtitles')![0]).toMatchObject({ start: mode === 'move' ? 5.4 : 4, end: 6.4 })
  expect(preview().props('snapshot').subtitles![0]).toMatchObject({ start: 4, end: 5 })
  expect(page!.get('.video-clip').attributes('style')).toBe(videoStyle)
  expect(saveEditorProject).not.toHaveBeenCalled()
  pointer(window, 'pointerup', 700); await flushPromises()
  expect(preview().props('snapshot').subtitles![0]!.end).toBeCloseTo(6.4)
  expect(preview().props('snapshot').audioClips).toEqual([])
  expect(preview().props('snapshot').clips).toEqual(saved.snapshot.clips)
  await action('撤销编辑')
  expect(preview().props('snapshot').subtitles![0]).toMatchObject({ start: 4, end: 5 })
  await action('重做编辑')
  expect(preview().props('snapshot').subtitles![0]!.end).toBeCloseTo(6.4)
})

it('留白不延长成片；点击和拖动播放头按显示轴换算，但不越过实际片尾', async () => {
  await open()
  const timeline = page!.get('.timeline-body')
  preparePointer(timeline.element)
  await timeline.trigger('click', { clientX: 500 })
  expect(parseFloat(page!.get<HTMLElement>('.timeline-playhead').element.style.left)).toBeCloseTo(50)
  pointer(timeline.element, 'pointerdown', 500)
  pointer(window, 'pointermove', 950); await page!.vm.$nextTick()
  expect(parseFloat(page!.get<HTMLElement>('.timeline-playhead').element.style.left)).toBeCloseTo(5 / 7 * 100)
  pointer(window, 'pointerup', 950); await flushPromises()
  expect(page!.get('[title="撤销编辑"]').attributes('disabled')).toBeDefined()
  expect(preview().props('snapshot').clips).toEqual(project().snapshot.clips)
  expect(saveEditorProject).not.toHaveBeenCalled()
})

it('排序入口直接捕获指针，松手一次提交且仍能撤销', async () => {
  await open()
  const clip = page!.get('.video-clip').element
  preparePointer(clip)
  pointer(clip, 'pointerdown', 100)
  pointer(window, 'pointermove', 900); await page!.vm.$nextTick()
  expect(page!.find('.timeline-feedback').exists()).toBe(false)
  pointer(window, 'pointerup', 900); await flushPromises()
  expect(preview().props('snapshot').clips.map(clip => clip.id)).toEqual(['b1', 'a1'])
  await action('撤销编辑'); expect(preview().props('snapshot').clips.map(clip => clip.id)).toEqual(['a1', 'b1'])
})

it('自动使用唯一预览，不保留原生节点和模式切换入口', async () => {
  await open()
  expect(preview().props('snapshot').clips).toHaveLength(2)
  expect(page!.find('video, audio, .open-canvas-preview, .close-preview').exists()).toBe(false)
  expect(page!.get('.inspector-start').attributes('disabled')).toBeUndefined()
  expect(page!.find('.panel-footer, .preview-heading, .timeline-footer').exists()).toBe(false)
  expect(page!.find('[title="将当前位置设为起点"], [title="将当前位置设为终点"], .property-panel').exists()).toBe(false)
  expect(page!.text()).not.toContain('只改变当前片段原声')
})
it('跨素材按成片时间分割，历史更新快照并保留位置', async () => {
  await open()
  await page!.findAll('.video-clip')[1]!.trigger('contextmenu')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  preview().vm.$emit('time', 3); await page!.vm.$nextTick()
  await action('分割')
  expect(preview().props('snapshot').clips.map(c => [c.assetId, c.sourceStart, c.sourceEnd])).toEqual([
    ['a', 1, 3], ['b', 0, 1], ['b', 1, 3],
  ])
  expect(preview().props('start')).toBe(3)
  await action('撤销编辑'); expect(preview().props('snapshot').clips).toHaveLength(2)
  await action('重做编辑'); expect(preview().props('snapshot').clips).toHaveLength(3)
  expect(preview().props('start')).toBe(3)
})
it('暂停修改字幕可保存，播放锁内容，Space只控制WebAV', async () => {
  await open(); await action('添加字幕')
  await page!.get('.subtitle-content').setValue('唯一预览的字幕')
  await page!.get('.subtitle-content').trigger('change'); await flushPromises()
  expect(preview().props('snapshot').subtitles![0]!.text).toBe('唯一预览的字幕')
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' })); await page!.vm.$nextTick()
  expect(page!.get('.subtitle-content').attributes('disabled')).toBeDefined()
  window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' })); await page!.vm.$nextTick()
  expect(page!.get('.subtitle-content').attributes('disabled')).toBeUndefined()
  await page!.get('.save-button').trigger('click'); await flushPromises()
  expect(vi.mocked(saveEditorProject).mock.calls[0]![0].snapshot.subtitles![0]!.text).toBe('唯一预览的字幕')
})

it('画面位置草稿不写工程，松手一次历史，撤销重做和保存恢复保留字幕位置', async () => {
  await open(); await action('添加字幕')
  const id = preview().props('snapshot').subtitles![0]!.id
  const position = { x: .2, y: .3 }
  preview().vm.$emit('select-subtitle', id)
  preview().vm.$emit('subtitle-position-draft', { id, position }); await page!.vm.$nextTick()
  expect(preview().props('subtitles')![0]!.position).toEqual(position)
  expect(preview().props('snapshot').subtitles![0]!.position).toBeUndefined()
  preview().vm.$emit('subtitle-position-draft', null)
  preview().vm.$emit('move-subtitle', id, position); await flushPromises()
  expect(preview().props('snapshot').subtitles![0]!.position).toEqual(position)
  await action('撤销编辑'); expect(preview().props('snapshot').subtitles![0]!.position).toBeUndefined()
  await action('重做编辑'); expect(preview().props('snapshot').subtitles![0]!.position).toEqual(position)
  await page!.get('.save-button').trigger('click'); await flushPromises()
  const calls = vi.mocked(saveEditorProject).mock.calls
  const saved = calls[calls.length - 1]![0].snapshot
  expect(saved.subtitles![0]!.position).toEqual(position)
  vi.mocked(getEditorProject).mockResolvedValueOnce({ ...project(), id: 'q', snapshot: saved })
  routing.route!.params = { projectId: 'q' }; await flushPromises()
  expect(preview().props('snapshot').subtitles![0]!.position).toEqual(position)
})

it('切换工程清空历史，不把前一个工程的字幕恢复到新工程', async () => {
  await open(); await action('添加字幕')
  expect(page!.get('[title="撤销编辑"]').attributes('disabled')).toBeUndefined()
  vi.mocked(getEditorProject).mockResolvedValueOnce({ ...project(), id: 'q', name: '新工程' })
  routing.route!.params = { projectId: 'q' }
  await flushPromises()
  expect(preview().props('snapshot').subtitles).toEqual([])
  expect(page!.get('[title="撤销编辑"]').attributes('disabled')).toBeDefined()
  expect(page!.get('[title="重做编辑"]').attributes('disabled')).toBeDefined()
})
it('区间使用WebAV临时快照，不提交内容或历史，返回恢复正式工程', async () => {
  await open(); await action('预览所选区间')
  expect(preview().props('temporary')).toBe(true)
  expect(preview().props('autoplay')).toBe(true)
  expect(preview().props('snapshot').clips).toHaveLength(1)
  expect(page!.find('video').exists()).toBe(false)
  expect(page!.get('[title="撤销编辑"]').attributes('disabled')).toBeDefined()
  preview().vm.$emit('stop-range'); await flushPromises()
  expect(preview().props('temporary')).toBe(false)
  expect(preview().props('snapshot').clips).toHaveLength(2)
  expect(saveEditorProject).not.toHaveBeenCalled()
})
it('预览失败不锁编辑和保存，显式重试仍是WebAV', async () => {
  await open()
  preview().vm.$emit('status', { ready: false, playing: false, seeking: false, preparing: false })
  await page!.vm.$nextTick()
  expect(page!.get('.inspector-end').attributes('disabled')).toBeUndefined()
  expect(page!.get('.save-button').attributes('disabled')).toBeUndefined()
  const old = preview(); old.vm.$emit('retry'); await flushPromises()
  expect(old.exists()).toBe(false)
  expect(preview().exists()).toBe(true)
  expect(page!.find('video').exists()).toBe(false)
})
it('单素材预览不改变成片位置，返回同一暂停会话', async () => {
  await open()
  const old = preview(); old.vm.$emit('time', 3.5); await page!.vm.$nextTick()
  // 5 秒成片加 2 秒尾部留白，3.5 秒对应显示轴中点。
  const position = page!.get('.timeline-playhead').attributes('style')
  expect(position).toContain('50%')
  await page!.findAll('.asset-preview-button')[1]!.trigger('click')
  expect(page!.find('.source-stub').exists()).toBe(true)
  await page!.get('.return-timeline').trigger('click')
  expect(preview().element).toBe(old.element)
  expect(page!.get('.timeline-playhead').attributes('style')).toBe(position)
})
it('空工程不因根素材复活；生成任务入口仍可初始化首段', async () => {
  const empty = project(); empty.snapshot.clips = []; empty.snapshot.selectedClipId = null
  vi.mocked(getEditorProject).mockResolvedValueOnce(empty)
  await open()
  expect(preview().exists()).toBe(false)
  expect(readAssetMetadata).not.toHaveBeenCalled()
  vi.mocked(getVideoTask).mockResolvedValue({ taskId: 't', status: 'succeeded', assetId: 'a', videoUrl: null, errorMessage: null, duration: 5 })
  routing.route!.params = { taskId: 't' }; await flushPromises()
  expect(preview().props('snapshot').clips[0]).toMatchObject({ assetId: 'a', sourceStart: 0, sourceEnd: 5 })
  expect(page!.get('[title="撤销编辑"]').attributes('disabled')).toBeDefined()
})
