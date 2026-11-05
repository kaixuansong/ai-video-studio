import { afterEach, expect, it, vi } from 'vitest'
import { buildPreviewPlan, createProjectPreview } from '../createProjectPreview'
import { createPreviewResources } from '../previewResources'
import type { ProjectSnapshot } from '@/shared/api/editorProjects'

const runtime = vi.hoisted(() => ({ active: new Set<{ destroy: () => void }>(), audio: vi.fn(), previewFrame: vi.fn() }))
vi.mock('../StreamingVideoClip', () => ({ StreamingVideoClip: class {
  hasAudio = false
  ready = Promise.resolve()
  constructor(public file: Blob, public start: number, public end: number) {}
  destroy = vi.fn()
} }))
vi.mock('../ProjectSubtitleClip', () => ({ ProjectSubtitleClip: class { ready = Promise.resolve(); destroy = vi.fn() } }))
vi.mock('../previewAudio', () => ({ readPreviewAudio: runtime.audio }))
vi.mock('../createPreviewStage', () => ({ PREVIEW_SIZE: { width: 960, height: 540 }, createPreviewStage: () => ({
  canvas: { pause: vi.fn(), previewFrame: runtime.previewFrame, removeSprite: (source: { destroy: () => void }) => {
    source.destroy(); runtime.active.delete(source)
  } },
  add: async (source: { ready: Promise<void>; destroy: () => void }) => { await source.ready; runtime.active.add(source); return source },
  present: runtime.previewFrame,
  destroy: () => { runtime.active.forEach(source => source.destroy()); runtime.active.clear() },
}) }))
afterEach(() => { runtime.active.clear(); vi.clearAllMocks() })

it('20段与300秒音乐不再被实验上限拒绝；只保留当前/下一视频及5秒音频窗口，定位远处释放旧对象', async () => {
  const snapshot: ProjectSnapshot = { assetId: 'a', selectedClipId: 'v0',
    clips: Array.from({ length: 20 }, (_, i) => ({ id: 'v' + i, assetId: 'a', sourceStart: 0, sourceEnd: 2, volume: 0 })),
    audioClips: [{ id: 'm', assetId: 'music', duration: 300, name: '长音乐', start: 0, sourceStart: 0, sourceEnd: 300, volume: .5 }],
  }
  expect(buildPreviewPlan(snapshot).duration).toBe(300)
  const resources = createPreviewResources()
  vi.spyOn(resources, 'readFile').mockResolvedValue(new Blob(['file']))
  runtime.audio.mockImplementation(async () => ({ ready: Promise.resolve(), destroy: vi.fn() }))
  const session = await createProjectPreview(document.createElement('div'), snapshot, new AbortController().signal, vi.fn(), vi.fn(), { resources })
  expect(session.activeCount).toBe(4) // 2视频+2音乐窗口；另有1字幕层。
  expect(runtime.active.size).toBe(5)
  expect(runtime.audio.mock.calls.map(call => call.slice(3, 5))).toEqual([[0, 5], [5, 10]])
  const old = [...runtime.active]
  await session.seek(30)
  expect(runtime.active.size).toBe(5)
  expect(runtime.audio.mock.calls.slice(2).map(call => call.slice(3, 5))).toEqual([[30, 35], [35, 40]])
  expect(old.slice(1).every(source => vi.mocked(source.destroy).mock.calls.length === 1)).toBe(true)
  await session.seek(240)
  expect(session.activeCount).toBe(2)
  expect(runtime.active.size).toBe(3) // 音乐尾部不保留远处的视频。
  await session.seek(300)
  expect(runtime.previewFrame).toHaveBeenLastCalledWith(299999999)
  session.destroy()
  expect(runtime.active.size).toBe(0)
})

it('新窗口文件未准备好时保留旧Sprite，不先删成黑屏', async () => {
  const snapshot: ProjectSnapshot = { assetId: 'a', selectedClipId: 'a1', clips: [
    { id: 'a1', assetId: 'a', sourceStart: 0, sourceEnd: 1, volume: 0 },
    { id: 'a2', assetId: 'a', sourceStart: 1, sourceEnd: 2, volume: 0 },
    { id: 'b', assetId: 'b', sourceStart: 0, sourceEnd: 1, volume: 0 },
  ] }
  const resources = createPreviewResources()
  const read = vi.spyOn(resources, 'readFile').mockResolvedValue(new Blob(['a']))
  const session = await createProjectPreview(document.createElement('div'), snapshot, new AbortController().signal, vi.fn(), vi.fn(), { resources })
  const previous = [...runtime.active]
  let complete!: (file: Blob) => void
  read.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const seeking = session.seek(2.5)
  expect(runtime.active.size).toBe(3)
  expect(previous.every(source => vi.mocked(source.destroy).mock.calls.length === 0)).toBe(true)
  complete(new Blob(['b'])); await seeking
  expect(runtime.active.size).toBe(2) // 目标视频和文字层，旧窗口已释放。
  session.destroy()
})
