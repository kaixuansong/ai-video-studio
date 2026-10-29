import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Blob as NodeBlob } from 'node:buffer'
import { composeWebavDemo, type DemoInput, type DemoProgress } from '../composeWebavDemo'

// 这里只验证应用交给库的时间/布局/生命周期，不模拟编解码正确性；后者由Edge真实输出验证。
const lib = vi.hoisted(() => ({
  supported: vi.fn<() => Promise<boolean>>(), ready: vi.fn<() => Promise<void>>(),
  clips: [] as { kind: string; destroy: ReturnType<typeof vi.fn>; splits: number[] }[],
  sprites: [] as { time: { offset: number; duration: number }; rect: { x: number; y: number; w: number; h: number }; zIndex: number }[],
  subtitle: vi.fn<(...args: unknown[]) => void>(), add: vi.fn<() => Promise<void>>(),
  output: vi.fn<(opts: unknown) => void>(), destroy: vi.fn<() => void>(),
  videoDuration: 6_000_000, musicDuration: 5_000_000, blockOutput: false,
  hasAudio: false, readAudio: vi.fn<(...args: unknown[]) => Promise<unknown>>(),
}))
vi.mock('@/shared/media/webavSources', () => ({
  BunnyVideoClip: class {
    meta: { width: number; height: number; duration: number }
    ready: Promise<typeof this.meta>
    hasAudio = lib.hasAudio
    destroy = vi.fn<() => void>()
    splits: number[] = []
    kind = 'video'
    constructor(_file: Blob, range: { start: number; end: number }) {
      this.meta = { width: 1920, height: 1080, duration: Math.round((range.end - range.start) * 1e6) }
      this.ready = lib.ready().then(() => this.meta)
      lib.clips.push(this)
    }
  },
  readAudioRange: lib.readAudio,
}))
vi.mock('@webav/av-cliper', () => {
  class Clip {
    meta = { duration: 6_000_000, width: 1920, height: 1080 }
    ready: Promise<typeof this.meta>
    destroy = vi.fn<() => void>()
    splits: number[] = []
    constructor(public kind = 'video') {
      this.meta = kind === 'video'
        ? { duration: lib.videoDuration, width: 1920, height: 1080 }
        : { duration: lib.musicDuration, width: 0, height: 0 }
      this.ready = lib.ready().then(() => this.meta)
      lib.clips.push(this)
    }
    async split(time: number) { this.splits.push(time); return [new Clip(this.kind), new Clip(this.kind)] }
  }
  return {
    MP4Clip: class extends Clip { constructor() { super('video') } },
    AudioClip: class extends Clip { constructor() { super('audio') } },
    EmbedSubtitlesClip: class extends Clip {
      constructor(...args: unknown[]) { super('subtitle'); lib.subtitle(...args) }
    },
    OffscreenSprite: class {
      ready = Promise.resolve()
      time = { offset: 0, duration: 0 }; rect = { x: 0, y: 0, w: 0, h: 0 }; zIndex = 0
      constructor(public clip: Clip) { lib.sprites.push(this) }
      destroy() { this.clip.destroy() }
    },
    Combinator: class {
      static isSupported = lib.supported
      stream: ReadableStreamDefaultController<Uint8Array> | null = null
      on() {}
      addSprite = lib.add
      output(opts: unknown) {
        lib.output(opts)
        return new ReadableStream<Uint8Array>({ start: ctrl => {
          if (lib.blockOutput) this.stream = ctrl
          else { ctrl.enqueue(new Uint8Array([1, 2, 3])); ctrl.close() }
        } })
      }
      destroy() { lib.destroy(); this.stream?.close(); this.stream = null }
    },
  }
})
const input = (): DemoInput => ({ videos: [new Blob(['a']), new Blob(['b'])], music: new Blob(['wav']), musicVolume: .5, text: '中文字幕' })
const progress = vi.fn<(value: DemoProgress) => void>()
beforeEach(() => {
  vi.clearAllMocks(); lib.clips.length = 0; lib.sprites.length = 0
  lib.videoDuration = 6_000_000; lib.musicDuration = 5_000_000; lib.blockOutput = false
  lib.hasAudio = false
  lib.readAudio.mockImplementation(async () => {
    const clip = { kind: 'audio', ready: Promise.resolve(), destroy: vi.fn<() => void>(), splits: [] as number[] }
    lib.clips.push(clip); return clip
  })
  lib.supported.mockResolvedValue(true); lib.ready.mockResolvedValue()
  vi.stubGlobal('isSecureContext', true)
  // jsdom的Blob不提供stream；仅测试换成Node标准Blob，生产不加兼容分支。
  vi.stubGlobal('Blob', NodeBlob)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('独立WebAV三轨验证', () => {
  it('源范围交给适配器，正确设置成片位置/字幕微秒/contain，不修改输入', async () => {
    const data = input(), originalText = data.text
    const result = await composeWebavDemo(data, new AbortController().signal, progress)
    expect(result.type).toBe('video/mp4'); expect(result.size).toBe(3)
    expect(data.text).toBe(originalText)
    expect(lib.readAudio).toHaveBeenCalledWith(data.music, { start: 1, end: 4.2 }, .5, expect.any(AbortSignal))
    expect(lib.sprites.map(s => s.time).slice(0, 3)).toEqual([
      { offset: 0, duration: 1_200_000 }, { offset: 1_200_000, duration: 1_200_000 },
      { offset: 400_000, duration: 3_200_000 },
    ])
    expect(lib.sprites[0]!.rect).toEqual({ x: 0, y: 0, w: 1280, h: 720 })
    expect(lib.sprites[3]!.zIndex).toBe(10)
    expect(lib.subtitle).toHaveBeenCalledWith([{ text: '中文字幕', start: 600_000, end: 1_800_000 }], expect.objectContaining({ fontSize: 36, bottomOffset: 108 }))
    expect(lib.add).toHaveBeenCalledTimes(4)
    expect(lib.output).toHaveBeenCalledWith({ maxTime: 3_600_000 })
    for (const clip of lib.clips) expect(clip.destroy).toHaveBeenCalled()
    expect(lib.destroy).toHaveBeenCalled()
  })
  it('空文件/空字幕在入口拒绝，不创建库对象', async () => {
    const data = input(); data.videos[0] = new Blob([])
    await expect(composeWebavDemo(data, new AbortController().signal, progress)).rejects.toThrow('非空')
    await expect(composeWebavDemo({ ...input(), text: ' ' }, new AbortController().signal, progress)).rejects.toThrow('字幕')
    expect(lib.clips).toHaveLength(0); expect(lib.supported).not.toHaveBeenCalled()
  })
  it('编码能力不足时解释失败，不创建输出', async () => {
    lib.supported.mockResolvedValueOnce(false)
    await expect(composeWebavDemo(input(), new AbortController().signal, progress)).rejects.toThrow('H.264 / AAC')
    expect(lib.output).not.toHaveBeenCalled()
  })
  it('存在原声时独立读取同一源范围，静音素材则不强行读取音频', async () => {
    lib.hasAudio = true
    const data = input()
    await composeWebavDemo(data, new AbortController().signal, progress)
    expect(lib.readAudio).toHaveBeenNthCalledWith(1, data.videos[0], { start: 1, end: 2.2 }, 1, expect.any(AbortSignal))
    expect(lib.readAudio).toHaveBeenNthCalledWith(2, data.videos[1], { start: 3, end: 4.2 }, 1, expect.any(AbortSignal))
    expect(lib.add).toHaveBeenCalledTimes(6)
  })
  it.each([-1, 2, NaN])('音量%j在外部入口拒绝', async volume => {
    await expect(composeWebavDemo({ ...input(), musicVolume: volume }, new AbortController().signal, progress)).rejects.toThrow('音量')
    expect(lib.clips).toHaveLength(0)
  })
  it('异步读取完成前取消，晚到ready不能继续分割/输出', async () => {
    let finish!: () => void
    lib.ready.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const result = composeWebavDemo(input(), controller.signal, progress).catch((error: unknown) => error)
    await vi.waitFor(() => expect(lib.clips).toHaveLength(1))
    controller.abort(); finish()
    expect(await result).toMatchObject({ name: 'AbortError' })
    expect(lib.output).not.toHaveBeenCalled(); expect(lib.clips[0]!.destroy).toHaveBeenCalled()
  })
  it('正在输出时取消，destroy关闭的半份流也不能成为结果', async () => {
    lib.blockOutput = true
    const controller = new AbortController()
    const result = composeWebavDemo(input(), controller.signal, progress).catch((error: unknown) => error)
    await vi.waitFor(() => expect(lib.output).toHaveBeenCalled())
    controller.abort()
    expect(await result).toMatchObject({ name: 'AbortError' })
    expect(lib.destroy).toHaveBeenCalled()
    for (const clip of lib.clips) expect(clip.destroy).toHaveBeenCalled()
  })
  it('库读取失败向页面传播，但释放已经持有的输入', async () => {
    lib.ready.mockRejectedValueOnce(new Error('损坏MP4'))
    await expect(composeWebavDemo(input(), new AbortController().signal, progress)).rejects.toThrow('损坏MP4')
    expect(lib.clips[0]!.destroy).toHaveBeenCalled(); expect(lib.output).not.toHaveBeenCalled()
  })
})
