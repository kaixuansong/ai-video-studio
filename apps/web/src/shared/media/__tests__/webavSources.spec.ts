import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BunnyVideoClip, readAudioRange } from '../webavSources'

const lib = vi.hoisted(() => ({
  canRead: vi.fn<() => Promise<boolean>>(), canDecode: vi.fn<() => Promise<boolean>>(),
  videoEnd: 6, audioPresent: true, width: 1920, height: 1080,
  getCanvas: vi.fn<(time: number) => Promise<{ canvas: HTMLCanvasElement } | null>>(),
  inputDisposals: [] as ReturnType<typeof vi.fn<() => void>>[],
  audioReady: vi.fn<() => Promise<void>>(), audioCalls: vi.fn<(...args: unknown[]) => void>(),
  pcm: [] as Float32Array[], audioDuration: 5e6,
  audioSources: [] as { destroy: ReturnType<typeof vi.fn<() => void>> }[],
  frames: vi.fn<(...args: unknown[]) => void>(),
}))
vi.mock('mediabunny', () => ({
  MP4: {}, BlobSource: class {},
  Input: class {
    dispose = vi.fn<() => void>()
    constructor() { lib.inputDisposals.push(this.dispose) }
    canRead = lib.canRead
    async computeDuration() { return lib.videoEnd }
    async getPrimaryVideoTrack() { return { canDecode: lib.canDecode,
      computeDuration: async () => lib.videoEnd,
      getDisplayWidth: async () => lib.width, getDisplayHeight: async () => lib.height } }
    async getPrimaryAudioTrack() { return lib.audioPresent ? {} : null }
  },
  CanvasSink: class { getCanvas = lib.getCanvas },
}))
vi.mock('@webav/av-cliper', () => ({
  AudioClip: class {
    data: Float32Array[]
    meta = { duration: lib.audioDuration, width: 0, height: 0, sampleRate: 10 }
    ready: Promise<typeof this.meta>
    destroy = vi.fn<() => void>()
    constructor(...args: unknown[]) {
      lib.audioCalls(...args)
      this.data = Array.isArray(args[0]) ? args[0] : lib.pcm
      this.ready = lib.audioReady().then(() => this.meta)
      lib.audioSources.push(this)
    }
    getPCMData() { return this.data }
  },
}))
beforeEach(() => {
  vi.clearAllMocks(); lib.inputDisposals.length = 0; lib.audioSources.length = 0
  lib.canRead.mockResolvedValue(true); lib.canDecode.mockResolvedValue(true); lib.audioReady.mockResolvedValue()
  lib.videoEnd = 6; lib.audioDuration = 5e6; lib.audioPresent = true; lib.width = 1920; lib.height = 1080
  const mono = new Float32Array(50).fill(.4); lib.pcm = [mono, mono]
  lib.getCanvas.mockResolvedValue({ canvas: document.createElement('canvas') })
  vi.stubGlobal('VideoFrame', class { constructor(...args: unknown[]) { lib.frames(...args) } })
  vi.stubGlobal('Blob', NodeBlob)
})
afterEach(() => vi.unstubAllGlobals())

describe('共享Mediabunny读取与WebAV合成边界', () => {
  it('只做微秒到秒/入点映射，不加固定偏移；末尾不继续取画面', async () => {
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 1, end: 2.2 })
    await source.ready
    expect(source.meta).toEqual({ width: 1920, height: 1080, duration: 1_200_000 })
    expect(source.hasAudio).toBe(true)
    const result = await source.tick(300_000)
    expect(lib.frames).toHaveBeenCalledWith(expect.anything(), { timestamp: 300_000 })
    expect(result.state).toBe('success')
    expect(await source.tick(1_200_000)).toEqual({ state: 'done' })
    expect(lib.getCanvas).toHaveBeenCalledExactlyOnceWith(1.3)
    source.destroy(); expect(lib.inputDisposals[0]).toHaveBeenCalledOnce()
  })
  it('素材时间起点前没有画面则保持空白，不拿首帧填充', async () => {
    lib.getCanvas.mockResolvedValueOnce(null); lib.audioPresent = false
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 0, end: 1 })
    await source.ready
    expect(source.hasAudio).toBe(false)
    expect(await source.tick(0)).toEqual({ video: null, state: 'success' })
    expect(lib.frames).not.toHaveBeenCalled(); source.destroy()
  })
  it('clone持有独立Input；失败的clone也释放自己的输入', async () => {
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 1, end: 2 })
    await source.ready
    const copy = await source.clone()
    copy.destroy()
    expect(lib.inputDisposals[1]).toHaveBeenCalledOnce()
    expect(lib.inputDisposals[0]).not.toHaveBeenCalled()
    lib.canRead.mockResolvedValueOnce(false)
    await expect(source.clone()).rejects.toThrow('有效MP4')
    expect(lib.inputDisposals[2]).toHaveBeenCalledOnce()
    source.destroy()
  })
  it('实际源范围不够时失败，入口拥有者仍可释放Input', async () => {
    lib.videoEnd = 2
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 1, end: 3 })
    await expect(source.ready).rejects.toThrow('视频裁剪终点3秒超出实际时长2.000000秒')
    source.destroy(); expect(lib.inputDisposals[0]).toHaveBeenCalledOnce()
  })
  it.each([5.041667, 5.041666])('源时长5.041666666666667秒，末尾%j按整数微秒比较，clone也可读取', async end => {
    lib.videoEnd = 5.041666666666667
    const range = { start: 0, end }, source = new BunnyVideoClip(new Blob(['mp4']), range, 60)
    await source.ready
    expect(source.meta.duration).toBe(Math.round(end * 1e6))
    const copy = await source.clone(); await copy.tick(5_000_000)
    expect(lib.getCanvas).toHaveBeenCalledWith(5)
    expect(range).toEqual({ start: 0, end })
    copy.destroy(); source.destroy()
  })
  it('只统一微秒精度：超过实际末尾一个整数微秒仍拒绝，不偷偷裁短', async () => {
    lib.videoEnd = 5.041666666666667
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 0, end: 5.041668 }, 60)
    await expect(source.ready).rejects.toThrow('视频裁剪终点5.041668秒超出实际时长5.041667秒')
    source.destroy()
  })
  it.each(['duration', 'width', 'height'])('视频%s超限给出独立提示，不混成范围越界', async kind => {
    if (kind === 'duration') lib.videoEnd = 61
    if (kind === 'width') lib.width = 4097
    if (kind === 'height') lib.height = 4097
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 0, end: 1 }, 60)
    await expect(source.ready).rejects.toThrow(kind === 'duration' ? '超过当前导出的60秒上限' : '单边不能超过4096像素')
    source.destroy()
  })
  it('正式导出允许60秒源，clone保留同一上限；实验默认仍为15秒', async () => {
    lib.videoEnd = 30
    const original = new BunnyVideoClip(new Blob(['mp4']), { start: 0, end: 1 })
    await expect(original.ready).rejects.toThrow('15秒'); original.destroy()
    const source = new BunnyVideoClip(new Blob(['mp4']), { start: 0, end: 1 }, 60)
    await source.ready
    const copy = await source.clone(); copy.destroy(); source.destroy()
  })
  it.each([0, .5, 1])('音量%j只处理新PCM，不传volume给库且不改共享原数组', async volume => {
    const result = await readAudioRange(new Blob(['wav']), { start: 1, end: 4.2 }, volume, new AbortController().signal)
    await result.ready
    const channels = result.getPCMData()
    expect(channels[0]).toHaveLength(32)
    expect(channels[0]![0]).toBeCloseTo(.4 * volume)
    expect(channels[0]).not.toBe(channels[1])
    expect(lib.pcm[0]![0]).toBeCloseTo(.4)
    expect(lib.audioCalls.mock.calls.every(args => args.length === 1)).toBe(true)
    expect(lib.audioSources[0]!.destroy).toHaveBeenCalledOnce()
    expect(lib.audioSources[1]!.destroy).not.toHaveBeenCalled(); result.destroy()
  })
  it('音频裁剪越界失败、取消晚到ready，都释放完整源PCM', async () => {
    await expect(readAudioRange(new Blob(['wav']), { start: 1, end: 6 }, 1, new AbortController().signal)).rejects.toThrow('覆盖源6秒')
    expect(lib.audioSources[0]!.destroy).toHaveBeenCalledOnce()
    const controller = new AbortController()
    let finish!: () => void
    lib.audioReady.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = readAudioRange(new Blob(['wav']), { start: 1, end: 4 }, 1, controller.signal).catch((error: unknown) => error)
    controller.abort(); finish()
    expect(await pending).toMatchObject({ name: 'AbortError' })
    expect(lib.audioSources[1]!.destroy).toHaveBeenCalledOnce()
    expect(lib.audioSources).toHaveLength(2)
  })
  it('只有视频原声允许缺失尾部补静音，不擅自截短作品或放宽音乐校验', async () => {
    const source = await readAudioRange(new Blob(['mp4']), { start: 4, end: 6 }, 1,
      new AbortController().signal, { maxKeptDuration: 30, allowSilenceTail: true })
    await source.ready
    expect(source.getPCMData()[0]).toHaveLength(20)
    expect(source.getPCMData()[0]!.slice(10)).toEqual(new Float32Array(10))
    source.destroy()
  })
  it('5分钟音乐保留第240至242.8秒，只返回2.8秒对应PCM及音量，不因整首长度拒绝', async () => {
    lib.audioDuration = 300e6
    const channel = new Float32Array(3000).fill(.1)
    channel.fill(.6, 2400, 2428); lib.pcm = [channel, channel]
    const result = await readAudioRange(new Blob(['long-wav']), { start: 240, end: 242.8 }, .5,
      new AbortController().signal, { maxKeptDuration: 30 })
    expect(result.getPCMData()[0]).toHaveLength(28)
    expect(result.getPCMData()[0]).toEqual(new Float32Array(28).fill(.3))
    expect(channel[2400]).toBeCloseTo(.6)
    expect(lib.audioSources[0]!.destroy).toHaveBeenCalledOnce(); result.destroy()
  })
  it('真正保留的音频超限在解码前拒绝；长音乐也不能选择实际末尾之外', async () => {
    const signal = new AbortController().signal
    await expect(readAudioRange(new Blob(['wav']), { start: 240, end: 271 }, 1, signal,
      { maxKeptDuration: 30 })).rejects.toThrow('保留的音频片段不能超过30秒')
    expect(lib.audioCalls).not.toHaveBeenCalled()
    lib.audioDuration = 300e6
    await expect(readAudioRange(new Blob(['wav']), { start: 299, end: 301 }, 1, signal,
      { maxKeptDuration: 30 })).rejects.toThrow('超出实际音频末尾')
    expect(lib.audioSources[0]!.destroy).toHaveBeenCalledOnce()
  })
  it('独立音频末尾也按整数微秒比较，小数舍入可接受但多一个微秒仍拒绝', async () => {
    lib.audioDuration = 5.041666666666667e6
    const signal = new AbortController().signal
    const source = await readAudioRange(new Blob(['wav']), { start: 1, end: 5.041667 }, 1, signal)
    source.destroy()
    await expect(readAudioRange(new Blob(['wav']), { start: 1, end: 5.041668 }, 1, signal)).rejects.toThrow('超出实际音频末尾')
  })
})
