import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameReader } from '../frameReader'

const mocks = vi.hoisted(() => ({
  canRead: vi.fn<() => Promise<boolean>>(),
  track: vi.fn<() => Promise<unknown>>(),
  canDecode: vi.fn<() => Promise<boolean>>(),
  first: vi.fn<() => Promise<number>>(),
  end: vi.fn<() => Promise<number>>(),
  width: vi.fn<() => Promise<number>>(),
  height: vi.fn<() => Promise<number>>(),
  codec: vi.fn<() => Promise<string>>(),
  getSample: vi.fn<(time: number) => Promise<unknown>>(),
  samples: vi.fn<(time: number) => AsyncIterable<unknown>>(),
  samplesAtTimestamps: vi.fn<(times: number[]) => AsyncIterable<unknown>>(),
  dispose: vi.fn<() => void>(),
  decoderOptions: vi.fn<(options: unknown) => void>(),
}))
vi.mock('mediabunny', () => ({
  MP4: {},
  BlobSource: class {},
  UrlSource: class {},
  Input: class {
    canRead = mocks.canRead
    getPrimaryVideoTrack = mocks.track
    dispose = mocks.dispose
  },
  VideoSampleSink: class {
    constructor(_track: unknown, options: unknown) { mocks.decoderOptions(options) }
    getSample = mocks.getSample
    samples = mocks.samples
    samplesAtTimestamps = mocks.samplesAtTimestamps
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mocks.canRead.mockResolvedValue(true)
  mocks.canDecode.mockResolvedValue(true)
  mocks.first.mockResolvedValue(0.04)
  mocks.end.mockResolvedValue(5.04)
  mocks.width.mockResolvedValue(1920)
  mocks.height.mockResolvedValue(1080)
  mocks.codec.mockResolvedValue('avc')
  mocks.getSample.mockResolvedValue({ timestamp: 0.04 })
  mocks.track.mockResolvedValue({
    canDecode: mocks.canDecode,
    getFirstTimestamp: mocks.first,
    computeDuration: mocks.end,
    getDisplayWidth: mocks.width,
    getDisplayHeight: mocks.height,
    getCodec: mocks.codec,
  })
})

describe('媒体读取边界', () => {
  it('将界面时间映射到非零轨道起点，释放可重复调用', async () => {
    const reader = createFrameReader('/api/assets/a/file', vi.fn())
    expect(await reader.readMetadata()).toMatchObject({
      duration: 5,
      startTimestamp: 0.04,
      codec: 'avc',
    })
    expect(mocks.decoderOptions).toHaveBeenCalledWith({ hardwareAcceleration: 'prefer-software' })
    await reader.getSample(1)
    expect(mocks.getSample).toHaveBeenLastCalledWith(1.04)
    await reader.getSample(100)
    expect(mocks.getSample).toHaveBeenLastCalledWith(5.04)
    await reader.getSample(-1)
    expect(mocks.getSample).toHaveBeenLastCalledWith(0.04)
    expect(mocks.samples).not.toHaveBeenCalled()
    await expect(reader.getSample(Number.NaN)).rejects.toThrow('有效数字')
    reader.dispose()
    reader.dispose()
    expect(mocks.dispose).toHaveBeenCalledTimes(1)
    await expect(reader.getSample(1)).rejects.toThrow('请先读取')
  })

  it('单点查不到导出视频的帧时，回退到迭代取帧并结束迭代', async () => {
    const frame = { timestamp: 1.033 }
    const finish = vi.fn()
    mocks.getSample.mockResolvedValueOnce(null)
    mocks.samples.mockImplementationOnce(async function* () {
      try { yield frame } finally { finish() }
    })
    const reader = createFrameReader('/api/assets/exported/file', vi.fn())
    await reader.readMetadata()
    expect(await reader.getSample(1)).toBe(frame)
    expect(mocks.samples).toHaveBeenCalledExactlyOnceWith(1.04)
    expect(finish).toHaveBeenCalledOnce()
    reader.dispose()
  })

  it('批量时间点只调用一次取帧迭代，保持非零轨道起点映射', async () => {
    mocks.samplesAtTimestamps.mockImplementationOnce(async function* () {
      yield { timestamp: .54 }
      yield { timestamp: 1.54 }
    })
    const reader = createFrameReader('/api/assets/a/file', vi.fn())
    await reader.readMetadata()
    const frames = []
    for await (const frame of reader.getSamples([.5, 1.5])) frames.push(frame)
    expect(mocks.samplesAtTimestamps).toHaveBeenCalledExactlyOnceWith([.54, 1.54])
    expect(frames).toHaveLength(2)
    expect(mocks.getSample).not.toHaveBeenCalled()
    reader.dispose()
  })

  it('批量取帧遇到空值时，仅补读缺少的那一帧', async () => {
    mocks.samplesAtTimestamps.mockImplementationOnce(async function* () {
      yield null
      yield { timestamp: 1.54 }
    })
    const finish = vi.fn()
    mocks.samples.mockImplementationOnce(async function* () {
      try { yield { timestamp: .55 } } finally { finish() }
    })
    const reader = createFrameReader('/api/assets/a/file', vi.fn())
    await reader.readMetadata()
    const frames = []
    for await (const frame of reader.getSamples([.5, 1.5])) frames.push(frame)
    expect(mocks.samples).toHaveBeenCalledExactlyOnceWith(.54)
    expect(frames).toEqual([{ timestamp: .55 }, { timestamp: 1.54 }])
    expect(finish).toHaveBeenCalledOnce()
    reader.dispose()
  })

  it.each([
    ['格式不可读', () => mocks.canRead.mockResolvedValue(false), '有效的 MP4'],
    ['没有视频轨', () => mocks.track.mockResolvedValue(null), '没有视频轨道'],
    ['编码不支持', () => mocks.canDecode.mockResolvedValue(false), '不支持这段视频的编码'],
    ['时长异常', () => mocks.end.mockResolvedValue(Number.NaN), '不超过 60 秒'],
    ['时长过大', () => mocks.end.mockResolvedValue(120), '不超过 60 秒'],
    ['尺寸过大', () => mocks.width.mockResolvedValue(8000), '4096'],
  ])('%s 有明确错误', async (_name, setup, expected) => {
    setup()
    const reader = createFrameReader(new File(['invalid'], 'test.mp4'), vi.fn())
    await expect(reader.readMetadata()).rejects.toThrow(expected)
    reader.dispose()
    expect(mocks.dispose).toHaveBeenCalledTimes(1)
  })
})
