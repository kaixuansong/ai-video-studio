import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IClip } from '@webav/av-cliper'
import { buildExportPlan, exportProject, type ExportSnapshot } from '../exportProject'

const lib = vi.hoisted(() => ({
  supported: vi.fn<() => Promise<boolean>>(), ready: vi.fn<() => Promise<void>>(),
  add: vi.fn<() => Promise<void>>(), output: vi.fn<(options: unknown) => void>(),
  audio: vi.fn<(...args: unknown[]) => Promise<IClip>>(), subtitle: vi.fn<(...args: unknown[]) => void>(),
  resources: [] as IClip[], sprites: [] as { time: { offset: number; duration: number }; rect: { w: number; h: number; x: number; y: number } }[],
  hasAudio: true, block: false,
}))
function fakeClip(): IClip {
  const meta = { width: 0, height: 0, duration: 1e6 }
  const clip = { meta, ready: Promise.resolve(meta), tick: async () => ({ state: 'success' as const }),
    clone: async () => fakeClip(), destroy: vi.fn<() => void>() } as IClip
  lib.resources.push(clip); return clip
}
vi.mock('@/shared/media/webavSources', () => ({
  BunnyVideoClip: class {
    meta = { width: 1920, height: 1080, duration: 1e6 }
    hasAudio = lib.hasAudio
    ready = lib.ready().then(() => this.meta)
    destroy = vi.fn<() => void>()
    constructor() { lib.resources.push(this as unknown as IClip) }
    async tick() { return { state: 'success' as const } }
    async clone() { const copy = fakeClip(); Object.assign(copy.meta, this.meta); return copy }
  }, readAudioRange: lib.audio,
}))
vi.mock('../ProjectSubtitleClip', () => ({ ProjectSubtitleClip: class {
  meta = { width: 1280, height: 720, duration: 4e6 }; ready = Promise.resolve(this.meta)
  destroy = vi.fn<() => void>()
  constructor(...args: unknown[]) { lib.subtitle(...args); lib.resources.push(this as unknown as IClip) }
  async tick() { return { state: 'success' as const } }
  async clone() { return fakeClip() }
} }))
vi.mock('@webav/av-cliper', () => {
  class Sprite {
    time = { offset: 0, duration: 0 }; rect = { w: 0, h: 0, x: 0, y: 0 }
    ready: Promise<void>
    constructor(public source: IClip) { this.ready = source.ready.then(() => {}) }
    async clone() { const copy = new Sprite(await this.source.clone()); await copy.ready; copy.time = { ...this.time }; copy.rect = { ...this.rect }; return copy }
    destroy() { this.source.destroy() }
  }
  return { OffscreenSprite: Sprite, Combinator: class {
    static isSupported = lib.supported
    stream: ReadableStreamDefaultController<Uint8Array> | null = null
    on() {}
    async addSprite(sprite: Sprite) { lib.sprites.push(await sprite.clone()); await lib.add() }
    output(opts: unknown) { lib.output(opts); return new ReadableStream<Uint8Array>({ start: ctrl => {
      if (lib.block) this.stream = ctrl
      else { ctrl.enqueue(new Uint8Array([1, 2, 3])); ctrl.close() }
    } }) }
    // 故意不释放内部clone，验证应用的owned集合能覆盖输出前失败的库边界。
    destroy() { this.stream?.close(); this.stream = null }
  } }
})
function snapshot(): ExportSnapshot { return {
  assets: [{ id: 'a', name: 'A', duration: 6 }],
  clips: [{ id: 'v1', assetId: 'a', sourceStart: 1, sourceEnd: 2.15 }, { id: 'v2', assetId: 'a', sourceStart: 4, sourceEnd: 4.75 }],
  subtitles: [{ id: 's', text: '字幕', start: .2, end: 2.7, fontSize: 36, color: '#ffffff' }],
  audioClips: [{ id: 'm1', assetId: 'music', name: 'M', duration: 5, sourceStart: 1, sourceEnd: 2, start: .4, volume: .5 },
    { id: 'm2', assetId: 'music', name: 'M', duration: 5, sourceStart: 3, sourceEnd: 4, start: 3, volume: .25 }],
} }
beforeEach(() => {
  vi.clearAllMocks(); lib.resources.length = 0; lib.sprites.length = 0; lib.hasAudio = true; lib.block = false
  lib.supported.mockResolvedValue(true); lib.ready.mockResolvedValue(); lib.add.mockResolvedValue()
  lib.audio.mockImplementation(async () => fakeClip())
  vi.stubGlobal('Blob', NodeBlob); vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation(async () => new Response('media')))
})
afterEach(() => vi.unstubAllGlobals())

describe('真实工程三轨导出', () => {
  it.each([0, .35, 1])('视频原声音量%j独立作用于该片段，音乐仍按自身音量合成', async volume => {
    const data = snapshot(); data.clips[0]!.volume = volume
    await exportProject(data, new AbortController().signal, () => {})
    const first = lib.audio.mock.calls.filter(args => (args[1] as { end: number }).end === 2.15)
    expect(first.map(args => args[2])).toEqual(volume === 0 ? [] : [volume])
    expect(lib.audio.mock.calls.find(args => (args[1] as { end: number }).end === 4.75)![2]).toBe(1)
    expect(lib.audio.mock.calls.filter(args => args[2] === .5 || args[2] === .25)).toHaveLength(2)
  })
  it('时长取三轨最晚结束，视频顺序拼接而音乐保留空白', () => {
    const plan = buildExportPlan(snapshot())
    expect(plan.duration).toBe(4)
    expect(plan.videos.map(v => [v.projectStart, v.projectEnd])).toEqual([[0, expect.closeTo(1.15)], [expect.closeTo(1.15), expect.closeTo(1.9)]])
  })
  it('不改快照，同资产只下载一次，正确映射源范围/位置/音量并交付双轨输出', async () => {
    const data = snapshot(), before = structuredClone(data)
    const result = await exportProject(data, new AbortController().signal, () => {})
    expect(result.type).toBe('video/mp4'); expect(result.size).toBe(3)
    expect(data).toEqual(before); expect(fetch).toHaveBeenCalledTimes(2)
    expect(lib.audio).toHaveBeenNthCalledWith(1, expect.any(Blob), { start: 1, end: 2.15 }, 1, expect.any(AbortSignal), { maxKeptDuration: 30, allowSilenceTail: true })
    expect(lib.audio).toHaveBeenNthCalledWith(3, expect.any(Blob), { start: 1, end: 2 }, .5, expect.any(AbortSignal), { maxKeptDuration: 30 })
    expect(lib.sprites.map(s => s.time)).toEqual([
      { offset: 0, duration: 1150000 }, { offset: 0, duration: 1150000 },
      { offset: 1150000, duration: 750000 }, { offset: 1150000, duration: 750000 },
      { offset: 400000, duration: 1000000 }, { offset: 3000000, duration: 1000000 },
      { offset: 0, duration: 4000000 },
    ])
    expect(lib.subtitle).toHaveBeenCalledWith(data.subtitles, 1280, 720, 4)
    expect(lib.output).toHaveBeenCalledWith({ maxTime: 4000000 })
    lib.resources.forEach(source => expect(source.destroy).toHaveBeenCalled())
  })
  it('没有原声不解码它；纯音乐或字幕工程仍可输出黑画面', async () => {
    lib.hasAudio = false
    const data = snapshot(); data.clips = []
    await exportProject(data, new AbortController().signal, () => {})
    expect(fetch).toHaveBeenCalledOnce(); expect(lib.audio).toHaveBeenCalledTimes(2)
    expect(lib.output).toHaveBeenCalledWith({ maxTime: 4000000 })
  })
  it('5分钟原音乐只保留2.8秒可以导出，保留范围而非原时长决定输出长度', async () => {
    const data = snapshot(); data.clips = []; data.subtitles = []
    data.audioClips = [{ ...data.audioClips[0]!, duration: 300, sourceStart: 240, sourceEnd: 242.8, start: .2 }]
    const before = structuredClone(data)
    expect(buildExportPlan(data).duration).toBeCloseTo(3)
    await exportProject(data, new AbortController().signal, () => {})
    expect(lib.audio).toHaveBeenCalledExactlyOnceWith(expect.any(Blob), { start: 240, end: 242.8 }, .5,
      expect.any(AbortSignal), { maxKeptDuration: 30 })
    expect(lib.output).toHaveBeenCalledWith({ maxTime: 3_000_000 })
    expect(data).toEqual(before)
  })
  it.each(['empty', 'long', 'clips', 'long-kept-music', 'late-music', 'video'])('容量%s在读取前失败，不截短或改写工程', async kind => {
    const data = snapshot()
    if (kind === 'empty') { data.clips = []; data.subtitles = []; data.audioClips = [] }
    if (kind === 'long') data.subtitles[0]!.end = 31
    if (kind === 'clips') data.clips = Array.from({ length: 11 }, (_, i) => ({ id: String(i), assetId: 'a', sourceStart: 0, sourceEnd: 1 }))
    if (kind === 'long-kept-music') Object.assign(data.audioClips[0]!, { duration: 300, sourceStart: 240, sourceEnd: 271 })
    if (kind === 'late-music') data.audioClips[0]!.start = 30
    if (kind === 'video') data.assets[0]!.duration = 61
    await expect(exportProject(data, new AbortController().signal, () => {})).rejects.toThrow(kind === 'video' ? '60秒' : '短工程')
    expect(fetch).not.toHaveBeenCalled(); expect(lib.output).not.toHaveBeenCalled()
  })
  it('能力不足或404有明确失败，没有成功输出', async () => {
    lib.supported.mockResolvedValueOnce(false)
    await expect(exportProject(snapshot(), new AbortController().signal, () => {})).rejects.toThrow('WebCodecs')
    vi.mocked(fetch).mockResolvedValueOnce(new Response('', { status: 404 }))
    await expect(exportProject(snapshot(), new AbortController().signal, () => {})).rejects.toThrow('404')
    expect(lib.output).not.toHaveBeenCalled()
  })
  it('超出文件容量时不解码', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(new Response('large', { headers: { 'Content-Length': String(101 * 1024 * 1024) } }))
    await expect(exportProject(snapshot(), new AbortController().signal, () => {})).rejects.toThrow('文件限制')
    expect(lib.resources).toHaveLength(0)
  })
  it('输出前添加失败，已被库克隆的资源也全部释放', async () => {
    lib.add.mockRejectedValueOnce(new Error('添加失败'))
    await expect(exportProject(snapshot(), new AbortController().signal, () => {})).rejects.toThrow('添加失败')
    expect(lib.resources.length).toBeGreaterThan(1)
    lib.resources.forEach(source => expect(source.destroy).toHaveBeenCalled())
    expect(lib.output).not.toHaveBeenCalled()
  })
  it('输出中取消会丢弃正常关闭的半份流并释放全部对象', async () => {
    lib.block = true
    const controller = new AbortController()
    const result = exportProject(snapshot(), controller.signal, () => {}).catch((error: unknown) => error)
    await vi.waitFor(() => expect(lib.output).toHaveBeenCalled())
    controller.abort(); expect(await result).toMatchObject({ name: 'AbortError' })
    lib.resources.forEach(source => expect(source.destroy).toHaveBeenCalled())
  })
})
