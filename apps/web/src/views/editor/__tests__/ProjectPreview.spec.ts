import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import ProjectPreview from '../ProjectPreview.vue'

const media = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('../createProjectPreview', () => ({ createProjectPreview: media.create }))
let page: VueWrapper | undefined
afterEach(() => { page?.unmount(); vi.resetAllMocks() })
const snapshot = { assetId: null, clips: [], selectedClipId: null }
function mockSession(canvas: { previewFrame: (time: number) => Promise<void> }, duration: number, destroy = vi.fn()) {
  return { canvas, destroy, plan: { duration }, updateSubtitles: vi.fn(), seek: (time: number) => canvas.previewFrame(Math.min(Math.round(time * 1e6), duration * 1e6 - 1)) }
}

it('打开只定位不播放；连续拖动串行处理最新目标，卸载取消并释放', async () => {
  const previewFrame = vi.fn().mockResolvedValue(undefined)
  const canvas = { previewFrame, play: vi.fn(), pause: vi.fn() }, destroy = vi.fn()
  media.create.mockResolvedValue(mockSession(canvas, 8, destroy))
  page = mount(ProjectPreview, { props: { snapshot, start: 2 } })
  await flushPromises()
  expect(previewFrame).toHaveBeenCalledWith(2e6)
  expect(canvas.play).not.toHaveBeenCalled()
  expect(page.get('.canvas-play').text()).toBe('')
  expect(page.get('.canvas-play').attributes('title')).toBe('播放 · Space')
  expect(page.emitted('status')![0]).toEqual([{ ready: false, playing: false, seeking: false, preparing: true }])
  const states = page.emitted('status')!
  expect(states[states.length - 1]).toEqual([{ ready: true, playing: false, seeking: false, preparing: false }])
  await page.get('.canvas-play').trigger('click')
  expect(canvas.play).toHaveBeenCalledWith({ start: 2e6, end: 8e6 })
  await page.get('.canvas-play').trigger('click')
  expect(canvas.pause).toHaveBeenCalledOnce()
  let finish!: () => void
  previewFrame.mockClear().mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  await page.get('.canvas-seek').setValue('3')
  await page.get('.canvas-seek').setValue('4')
  await page.get('.canvas-seek').setValue('5')
  expect(previewFrame).toHaveBeenCalledTimes(1)
  finish(); await flushPromises()
  expect(previewFrame.mock.calls.map(call => call[0])).toEqual([3e6, 5e6])
  const times = page.emitted('time')!
  expect(times[times.length - 1]).toEqual([5])
  const signal = media.create.mock.calls[0]![2] as AbortSignal
  page.unmount(); page = undefined
  expect(signal.aborted).toBe(true)
  expect(destroy).toHaveBeenCalledOnce()
})

it('准备失败保留错误且解除准备锁，只允许显式重试，不切原生', async () => {
  media.create.mockRejectedValueOnce(new Error('读取素材失败'))
  page = mount(ProjectPreview, { props: { snapshot, start: 0 } })
  await flushPromises()
  expect(page.get('.preview-error').text()).toContain('读取素材失败')
  expect(page.get('.canvas-play').attributes('disabled')).toBeDefined()
  await page.get('.retry-preview').trigger('click')
  expect(page.emitted('retry')).toHaveLength(1)
  expect(page.find('.close-preview').exists()).toBe(false)
  const states = page.emitted('status')!
  expect(states[states.length - 1]).toEqual([{ ready: false, playing: false, seeking: false, preparing: false }])
  expect(media.create).toHaveBeenCalledOnce()
})

it('新工程变短时停在新片尾而非归零，取最后有效画面且不自动播放', async () => {
  const canvas = { previewFrame: vi.fn().mockResolvedValue(undefined), play: vi.fn(), pause: vi.fn() }
  media.create.mockResolvedValue(mockSession(canvas, 3))
  page = mount(ProjectPreview, { props: { snapshot, start: 5 } })
  await flushPromises()
  expect(page.get('.canvas-time').text()).toBe('3.00 / 3.00 秒')
  expect(canvas.previewFrame).toHaveBeenLastCalledWith(2_999_999)
  expect(page.emitted('time')).toEqual([[3]])
  expect(canvas.play).not.toHaveBeenCalled()
})

it('显式区间预览准备后播放，到末尾通知返回正式成片，手动暂停不冒充结束', async () => {
  const canvas = { previewFrame: vi.fn().mockResolvedValue(undefined), play: vi.fn(), pause: vi.fn() }
  media.create.mockResolvedValue(mockSession(canvas, 1))
  page = mount(ProjectPreview, { props: { snapshot, start: 0, autoplay: true, temporary: true } })
  await flushPromises()
  expect(canvas.play).toHaveBeenCalledOnce()
  const onTime = media.create.mock.calls[0]![3] as (time: number) => void
  const onPaused = media.create.mock.calls[0]![4] as () => void
  onTime(.98); onPaused(); await flushPromises()
  expect(page.emitted('finish-range')).toHaveLength(1)
})

it('暂停时字幕草稿直接更新文字层，不重建媒体会话；片尾重播先准备起点窗口', async () => {
  const canvas = { previewFrame: vi.fn().mockResolvedValue(undefined), play: vi.fn(), pause: vi.fn() }
  const session = mockSession(canvas, 300)
  media.create.mockResolvedValue(session)
  page = mount(ProjectPreview, { props: { snapshot, start: 300, subtitles: [] } })
  await flushPromises()
  const subtitles = [{ id: 's', text: '草稿', start: 299, end: 300, fontSize: 36, color: '#ffffff' }]
  await page.setProps({ subtitles }); await flushPromises()
  expect(session.updateSubtitles).toHaveBeenLastCalledWith(subtitles, 300)
  expect(media.create).toHaveBeenCalledOnce()
  await page.get('.canvas-play').trigger('click'); await flushPromises()
  expect(canvas.previewFrame).toHaveBeenLastCalledWith(0)
  expect(canvas.play).toHaveBeenLastCalledWith({ start: 0, end: 300e6 })
})
