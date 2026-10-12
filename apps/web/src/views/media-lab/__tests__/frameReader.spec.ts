import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameReader } from '../frameReader'

const mocks = vi.hoisted(() => ({
  canRead: vi.fn(),
  track: vi.fn(),
  canDecode: vi.fn(),
  first: vi.fn(),
  end: vi.fn(),
  width: vi.fn(),
  height: vi.fn(),
  codec: vi.fn(),
  getSample: vi.fn(),
  dispose: vi.fn(),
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
    getSample = mocks.getSample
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
    await reader.getSample(1)
    expect(mocks.getSample).toHaveBeenLastCalledWith(1.04)
    await reader.getSample(100)
    expect(mocks.getSample).toHaveBeenLastCalledWith(5.04)
    await reader.getSample(-1)
    expect(mocks.getSample).toHaveBeenLastCalledWith(0.04)
    await expect(reader.getSample(Number.NaN)).rejects.toThrow('有效数字')
    reader.dispose()
    reader.dispose()
    expect(mocks.dispose).toHaveBeenCalledTimes(1)
    await expect(reader.getSample(1)).rejects.toThrow('请先读取')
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
