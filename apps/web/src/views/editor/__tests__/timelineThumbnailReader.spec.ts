import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import { createFrameReader, type FrameReader, type FrameMetadata } from '@/shared/media/frameReader'

vi.mock('@/shared/media/frameReader', () => ({ createFrameReader: vi.fn<typeof createFrameReader>() }))
let readTimelineThumbnails: typeof import('../timelineThumbnails')['readTimelineThumbnails']
let readAssetThumbnail: typeof import('../timelineThumbnails')['readAssetThumbnail']
const metadata: FrameMetadata = { duration: 20, startTimestamp: .04, width: 1920, height: 1080, codec: 'avc' }
type Sample = NonNullable<Awaited<ReturnType<FrameReader['getSample']>>>
const sample = () => ({ drawWithFit: vi.fn(), close: vi.fn() }) as unknown as Sample
const makeReader = (): FrameReader => ({
  readMetadata: vi.fn<FrameReader['readMetadata']>().mockResolvedValue(metadata),
  getSample: vi.fn<FrameReader['getSample']>(),
  getSamples: vi.fn<FrameReader['getSamples']>().mockImplementation(async function* (times) {
    for (const _time of times) yield sample()
  }),
  dispose: vi.fn(),
})
const signal = () => new AbortController().signal
let reader: FrameReader

beforeEach(async () => {
  vi.resetModules()
  const module = await import('../timelineThumbnails')
  readTimelineThumbnails = module.readTimelineThumbnails
  readAssetThumbnail = module.readAssetThumbnail
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('VideoDecoder', class {})
  reader = makeReader()
  vi.mocked(createFrameReader).mockReset().mockImplementation(() => reader)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({} as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,frame')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('素材级批量缩略图', () => {
  it('手动重试只清除指定素材缓存，不影响其他素材', async () => {
    const { retryAssetThumbnails, getThumbnailRetryVersion } = await import('../timelineThumbnails')
    await readTimelineThumbnails('a', 0, 6, signal())
    await readTimelineThumbnails('b', 0, 6, signal())
    expect(createFrameReader).toHaveBeenCalledTimes(2)
    retryAssetThumbnails('a')
    expect(getThumbnailRetryVersion('a')).toBe(1)
    expect(getThumbnailRetryVersion('b')).toBe(0)
    await readTimelineThumbnails('a', 0, 6, signal())
    await readTimelineThumbnails('b', 0, 6, signal())
    expect(createFrameReader).toHaveBeenCalledTimes(3)
  })

  it('底层读取失败关闭reader后，仍返回原始错误而不是关闭提示', async () => {
    const reason = new Error('HTTP 503')
    vi.mocked(reader.readMetadata).mockImplementationOnce(async () => {
      vi.mocked(createFrameReader).mock.calls[0]![1](reason)
      throw new Error('素材已关闭')
    })
    await expect(readTimelineThumbnails('a', 0, 6, signal())).rejects.toBe(reason)
  })

  it('同素材封面和重复片段合并、排序去重，一次批量读取后共同展示', async () => {
    const results = await Promise.all([
      readTimelineThumbnails('a', 2, 8, signal()),
      readTimelineThumbnails('a', 2, 8, signal()),
      readAssetThumbnail('a', signal()),
    ])
    expect(createFrameReader).toHaveBeenCalledOnce()
    expect(reader.getSamples).toHaveBeenCalledOnce()
    const times = vi.mocked(reader.getSamples).mock.calls[0]![0]
    expect(times).toHaveLength(7)
    times.forEach((time, index) => expect(time + metadata.startTimestamp).toBeCloseTo([.14, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5][index]!))
    expect(results[0]).toHaveLength(6)
    expect(results[0]).not.toBe(results[1])
    expect(results[2]).toContain('data:image/jpeg')
    expect(reader.dispose).toHaveBeenCalledOnce()
    await readTimelineThumbnails('a', 2, 8, signal())
    expect(createFrameReader).toHaveBeenCalledOnce()
  })

  it('不同范围的相同源时间复用图片，不把相近时间点混为一帧', async () => {
    await readTimelineThumbnails('a', 0, 6, signal()) // .5/1.5/.../5.5
    await readTimelineThumbnails('a', 1, 7, signal()) // 只补6.5
    expect(reader.getSamples).toHaveBeenCalledTimes(2)
    const missing = vi.mocked(reader.getSamples).mock.calls[1]![0]
    expect(missing).toHaveLength(1)
    expect(missing[0]! + metadata.startTimestamp).toBeCloseTo(6.5)
    await readTimelineThumbnails('a', .001, 6.001, signal())
    expect(vi.mocked(reader.getSamples).mock.calls[2]![0]).toHaveLength(6)
  })

  it('不同素材最多并发两个，任一完成即启动第三个', async () => {
    let finish!: (value: FrameMetadata) => void
    vi.mocked(reader.readMetadata).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const second = makeReader(), third = makeReader()
    let finishSecond!: (value: FrameMetadata) => void
    vi.mocked(second.readMetadata).mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve }))
    vi.mocked(createFrameReader).mockReturnValueOnce(reader).mockReturnValueOnce(second).mockReturnValueOnce(third)
    const a = readTimelineThumbnails('a', 0, 5, signal())
    const b = readTimelineThumbnails('b', 0, 5, signal())
    const c = readTimelineThumbnails('c', 0, 5, signal())
    await flushPromises()
    expect(createFrameReader).toHaveBeenCalledTimes(2)
    finishSecond(metadata)
    await b; await c
    expect(createFrameReader).toHaveBeenCalledTimes(3)
    expect(reader.dispose).not.toHaveBeenCalled()
    expect(second.dispose).toHaveBeenCalledOnce()
    expect(third.dispose).toHaveBeenCalledOnce()
    finish(metadata)
    await a
  })

  it('封面读到即交付，不等待同素材片段的整批图片', async () => {
    let finish!: () => void
    vi.mocked(reader.getSamples).mockImplementationOnce(async function* (times) {
      yield sample()
      await new Promise<void>(resolve => { finish = resolve })
      for (const _time of times.slice(1)) yield sample()
    })
    const cover = readAssetThumbnail('a', signal())
    let complete = false
    const frames = readTimelineThumbnails('a', 2, 8, signal()).then(result => { complete = true; return result })
    expect(await cover).toContain('data:image/jpeg')
    await flushPromises()
    expect(complete).toBe(false)
    finish()
    expect(await frames).toHaveLength(6)
    expect(createFrameReader).toHaveBeenCalledOnce()
  })

  it('取消一个消费者不影响同素材的其他片段，全部取消才关闭读取', async () => {
    let finish!: (value: FrameMetadata) => void
    vi.mocked(reader.readMetadata).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const canceled = readTimelineThumbnails('a', 0, 5, controller.signal).catch((error: Error) => error)
    const kept = readTimelineThumbnails('a', 1, 6, signal())
    await flushPromises()
    controller.abort()
    expect(await canceled).toHaveProperty('name', 'AbortError')
    expect(reader.dispose).not.toHaveBeenCalled()
    finish(metadata)
    expect(await kept).toHaveLength(6)
    expect(reader.dispose).toHaveBeenCalledOnce()
  })

  it('取帧中全部取消会立即释放reader，迟到帧也关闭且不编码', async () => {
    let finish!: (value: Sample) => void
    const late = sample()
    vi.mocked(reader.getSamples).mockImplementationOnce(async function* () {
      yield await new Promise<Sample>(resolve => { finish = resolve })
    })
    const controller = new AbortController()
    const canceled = readTimelineThumbnails('a', 0, 5, controller.signal).catch((error: Error) => error)
    await flushPromises()
    controller.abort()
    expect(await canceled).toHaveProperty('name', 'AbortError')
    expect(reader.dispose).toHaveBeenCalled()
    finish(late)
    await flushPromises()
    expect(late.close).toHaveBeenCalledOnce()
    expect(late.drawWithFit).not.toHaveBeenCalled()
    expect(HTMLCanvasElement.prototype.toDataURL).not.toHaveBeenCalled()
  })

  it('一个非法范围不影响其他片段；解码失败释放资源且可以重新请求', async () => {
    const bad = readTimelineThumbnails('a', 0, 30, signal()).catch((error: Error) => error)
    const good = readTimelineThumbnails('a', 0, 6, signal())
    expect(await bad).toHaveProperty('message', '片段范围超出实际视频轨道')
    expect(await good).toHaveLength(6)
    const failedReader = makeReader()
    vi.mocked(failedReader.getSamples).mockImplementationOnce(async function* () { throw new Error('解码失败') })
    vi.mocked(createFrameReader).mockReturnValueOnce(failedReader).mockReturnValueOnce(makeReader())
    await expect(readTimelineThumbnails('b', 0, 6, signal())).rejects.toThrow('解码失败')
    expect(failedReader.dispose).toHaveBeenCalledOnce()
    expect(await readTimelineThumbnails('b', 0, 6, signal())).toHaveLength(6)
  })

  it('排队前取消不读取；缓存最多保留10个素材、每素材24帧', async () => {
    const controller = new AbortController(); controller.abort()
    await expect(readAssetThumbnail('canceled', controller.signal)).rejects.toHaveProperty('name', 'AbortError')
    expect(createFrameReader).not.toHaveBeenCalled()
    for (let i = 0; i < 11; i++) await readTimelineThumbnails(`asset-${i}`, 0, 6, signal())
    expect(createFrameReader).toHaveBeenCalledTimes(11)
    await readTimelineThumbnails('asset-0', 0, 6, signal())
    expect(createFrameReader).toHaveBeenCalledTimes(12)
    await Promise.all(Array.from({ length: 5 }, (_, i) => readTimelineThumbnails('many', i * 2, i * 2 + 1, signal())))
    const before = vi.mocked(createFrameReader).mock.calls.length
    await readTimelineThumbnails('many', 0, 1, signal())
    expect(createFrameReader).toHaveBeenCalledTimes(before + 1)
  })
})
