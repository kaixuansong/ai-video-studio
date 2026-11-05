import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFrameReader, type FrameReader, type FrameMetadata } from '@/shared/media/frameReader'
// 每例重新加载模块，隔离真实的队列和内存缓存，不为测试暴露生产清空接口。
let readTimelineThumbnails: typeof import('../timelineThumbnails')['readTimelineThumbnails']
let readAssetThumbnail: typeof import('../timelineThumbnails')['readAssetThumbnail']

vi.mock('@/shared/media/frameReader', () => ({ createFrameReader: vi.fn<typeof createFrameReader>() }))
const metadata: FrameMetadata = { duration: 20, startTimestamp: .04, width: 1920, height: 1080, codec: 'avc' }
type Sample = NonNullable<Awaited<ReturnType<FrameReader['getSample']>>>
const sample = () => ({ drawWithFit: vi.fn<Sample['drawWithFit']>(), close: vi.fn<Sample['close']>() }) as unknown as Sample
const makeReader = (): FrameReader => ({ readMetadata: vi.fn<FrameReader['readMetadata']>().mockResolvedValue(metadata),
  getSample: vi.fn<FrameReader['getSample']>().mockImplementation(async () => sample()), dispose: vi.fn<FrameReader['dispose']>() })
let reader: FrameReader
let context: CanvasRenderingContext2D

beforeEach(async () => {
  vi.resetModules()
  const thumbnails = await import('../timelineThumbnails')
  readTimelineThumbnails = thumbnails.readTimelineThumbnails
  readAssetThumbnail = thumbnails.readAssetThumbnail
  vi.stubGlobal('isSecureContext', true)
  vi.stubGlobal('VideoDecoder', class {})
  reader = makeReader()
  vi.mocked(createFrameReader).mockReset().mockReturnValue(reader)
  context = {} as CanvasRenderingContext2D
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,thumbnail')
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

describe('时间线有限缩略图读取', () => {
  it('同范围同时排队三次只取六帧；命中返回独立数组且已取消请求不读缓存', async () => {
    const signal = new AbortController().signal
    const results = await Promise.all(Array.from({ length: 3 }, () => readTimelineThumbnails('a', 0, 5, signal)))
    expect(createFrameReader).toHaveBeenCalledOnce()
    expect(reader.getSample).toHaveBeenCalledTimes(6)
    expect(reader.dispose).toHaveBeenCalledOnce()
    expect(results[0]).toEqual(results[1])
    expect(results[0]).not.toBe(results[1])
    results[0]!.pop()
    expect(await readTimelineThumbnails('a', 0, 5, signal)).toHaveLength(6)
    const canceled = new AbortController(); canceled.abort()
    await expect(readTimelineThumbnails('a', 0, 5, canceled.signal)).rejects.toHaveProperty('name', 'AbortError')
    expect(createFrameReader).toHaveBeenCalledOnce()
  })

  it('不同素材、入点、出点和封面不能误命中，封面本身可复用', async () => {
    const signal = new AbortController().signal
    await readTimelineThumbnails('a', 0, 5, signal)
    await readTimelineThumbnails('b', 0, 5, signal)
    await readTimelineThumbnails('a', 1, 5, signal)
    await readTimelineThumbnails('a', 0, 4, signal)
    await readAssetThumbnail('a', signal)
    await readAssetThumbnail('a', signal)
    expect(createFrameReader).toHaveBeenCalledTimes(5)
    expect(reader.getSample).toHaveBeenCalledTimes(25)
  })

  it.each(['失败', '取消'])('%s结果不缓存，后续同范围请求可以重新读取', async reason => {
    const controller = new AbortController()
    vi.mocked(reader.getSample).mockImplementationOnce(async () => {
      if (reason === '取消') controller.abort()
      else throw new Error('取帧失败')
      return sample()
    })
    const first = readTimelineThumbnails('a', 0, 5, controller.signal)
    const second = readTimelineThumbnails('a', 0, 5, new AbortController().signal)
    await expect(first).rejects.toThrow()
    expect(await second).toHaveLength(6)
    expect(createFrameReader).toHaveBeenCalledTimes(2)
    expect(reader.getSample).toHaveBeenCalledTimes(7)
  })

  it('最多保留40组，命中更新最近使用顺序，淘汰后才重新取帧', async () => {
    const signal = new AbortController().signal
    for (let i = 0; i < 40; i++) await readTimelineThumbnails(`asset-${i}`, 0, 5, signal)
    await readTimelineThumbnails('asset-0', 0, 5, signal) // 刷新最近使用，不应淘汰它。
    await readTimelineThumbnails('asset-40', 0, 5, signal)
    await readTimelineThumbnails('asset-0', 0, 5, signal)
    expect(createFrameReader).toHaveBeenCalledTimes(41)
    await readTimelineThumbnails('asset-1', 0, 5, signal)
    expect(createFrameReader).toHaveBeenCalledTimes(42)
  })

  it('封面只取开头约0.1秒一张，完成即释放reader', async () => {
    expect(await readAssetThumbnail('a', new AbortController().signal)).toBe('data:image/jpeg;base64,thumbnail')
    expect(reader.getSample).toHaveBeenCalledExactlyOnceWith(.1)
    expect(reader.dispose).toHaveBeenCalledOnce()
  })
  it('封面和轨道共用队列，不能同时打开两个取帧reader', async () => {
    let finish!: (value: FrameMetadata) => void
    vi.mocked(reader.readMetadata).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const second = makeReader()
    vi.mocked(createFrameReader).mockReturnValueOnce(reader).mockReturnValueOnce(second)
    const cover = readAssetThumbnail('a', new AbortController().signal)
    const frames = readTimelineThumbnails('b', 0, 2, new AbortController().signal)
    await Promise.resolve()
    expect(createFrameReader).toHaveBeenCalledOnce()
    finish(metadata); await cover; await frames
    expect(second.getSample).toHaveBeenCalledTimes(6)
    expect(reader.dispose).toHaveBeenCalledOnce()
    expect(second.dispose).toHaveBeenCalledOnce()
  })
  it('六个源区间中点取帧，抵消reader的非零首帧偏移，每帧用完释放', async () => {
    const samples = Array.from({ length: 6 }, sample)
    samples.forEach(s => vi.mocked(reader.getSample).mockResolvedValueOnce(s))
    const images = await readTimelineThumbnails('asset-a', 2, 8, new AbortController().signal)
    expect(createFrameReader).toHaveBeenCalledWith('/api/assets/asset-a/file', expect.any(Function))
    expect(images).toHaveLength(6)
    expect(vi.mocked(reader.getSample).mock.calls.map(([time]) => time + metadata.startTimestamp)).toEqual([2.5, 3.5, 4.5, 5.5, 6.5, 7.5])
    for (const s of samples) {
      expect(s.drawWithFit).toHaveBeenCalledExactlyOnceWith(context, { fit: 'cover' })
      expect(s.close).toHaveBeenCalledOnce()
    }
    expect(HTMLCanvasElement.prototype.toDataURL).toHaveBeenCalledWith('image/jpeg', .7)
    expect(reader.dispose).toHaveBeenCalledOnce()
  })
  it('很短的范围也只取内部，不把右端点当取帧位置', async () => {
    await readTimelineThumbnails('a', 3, 3.1, new AbortController().signal)
    const times = vi.mocked(reader.getSample).mock.calls.map(([time]) => time + metadata.startTimestamp)
    expect(times).toHaveLength(6)
    expect(times.every(time => time > 3 && time < 3.1)).toBe(true)
  })
  it('一次只开一个reader，上一段失败也继续下一段', async () => {
    let reject!: (reason: Error) => void
    vi.mocked(reader.readMetadata).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    const second = makeReader()
    vi.mocked(createFrameReader).mockReturnValueOnce(reader).mockReturnValueOnce(second)
    const failed = readTimelineThumbnails('a', 0, 2, new AbortController().signal).catch((error: Error) => error)
    const next = readTimelineThumbnails('b', 0, 2, new AbortController().signal)
    await Promise.resolve()
    expect(createFrameReader).toHaveBeenCalledOnce()
    reject(new Error('读取失败'))
    expect(await failed).toHaveProperty('message', '读取失败')
    expect(await next).toHaveLength(6)
    expect(second.dispose).toHaveBeenCalledOnce()
  })
  it('排队期间取消的片段不创建reader', async () => {
    let finish!: (value: FrameMetadata) => void
    vi.mocked(reader.readMetadata).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const first = readTimelineThumbnails('a', 0, 2, new AbortController().signal)
    const controller = new AbortController()
    const canceled = readTimelineThumbnails('b', 0, 2, controller.signal).catch((error: Error) => error)
    await Promise.resolve()
    controller.abort(); finish(metadata)
    await first
    expect(await canceled).toHaveProperty('name', 'AbortError')
    expect(createFrameReader).toHaveBeenCalledOnce()
  })
  it('读取中取消立即dispose，迟到的sample仍释放且不编码', async () => {
    let finish!: (value: Sample) => void
    vi.mocked(reader.getSample).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const controller = new AbortController()
    const canceled = readTimelineThumbnails('a', 0, 2, controller.signal).catch((error: Error) => error)
    await Promise.resolve(); await Promise.resolve()
    controller.abort()
    expect(reader.dispose).toHaveBeenCalled()
    const late = sample(); finish(late)
    expect(await canceled).toHaveProperty('name', 'AbortError')
    expect(late.close).toHaveBeenCalledOnce()
    expect(late.drawWithFit).not.toHaveBeenCalled()
    expect(HTMLCanvasElement.prototype.toDataURL).not.toHaveBeenCalled()
  })
  it('超时取消reader并继续后续任务', async () => {
    const timeout = new AbortController()
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(timeout.signal)
    let reject!: (reason: Error) => void
    vi.mocked(reader.readMetadata).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    vi.mocked(reader.dispose).mockImplementation(() => reject(new Error('读取取消')))
    const failed = readTimelineThumbnails('a', 0, 2, new AbortController().signal).catch((error: Error) => error)
    await Promise.resolve(); timeout.abort()
    expect(await failed).toHaveProperty('message', '读取取消')
    expect(AbortSignal.timeout).toHaveBeenCalledWith(15000)
    vi.mocked(createFrameReader).mockReturnValue(makeReader())
    expect(await readTimelineThumbnails('b', 0, 2, new AbortController().signal)).toHaveLength(6)
  })
  it.each(['metadata', 'missing-frame', 'draw', 'encode', 'canvas', 'range'])('失败%s释放资源，不生成半组图片', async phase => {
    const frame = sample()
    vi.mocked(reader.getSample).mockResolvedValue(frame)
    if (phase === 'metadata') vi.mocked(reader.readMetadata).mockRejectedValueOnce(new Error('读取失败'))
    if (phase === 'missing-frame') vi.mocked(reader.getSample).mockResolvedValueOnce(null)
    if (phase === 'draw') vi.mocked(frame.drawWithFit).mockImplementationOnce(() => { throw new Error('绘制失败') })
    if (phase === 'encode') vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockImplementationOnce(() => { throw new Error('编码失败') })
    if (phase === 'canvas') vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(null)
    await expect(readTimelineThumbnails('a', 0, phase === 'range' ? 30 : 2, new AbortController().signal)).rejects.toThrow(/.+/)
    expect(reader.dispose).toHaveBeenCalledOnce()
    expect(vi.mocked(frame.close).mock.calls.length).toBe(phase === 'draw' || phase === 'encode' ? 1 : 0)
  })
  it.each(['insecure', 'unsupported'])('浏览器%s不创建reader', async kind => {
    if (kind === 'insecure') vi.stubGlobal('isSecureContext', false)
    else delete (window as unknown as Record<string, unknown>).VideoDecoder
    await expect(readTimelineThumbnails('a', 0, 2, new AbortController().signal)).rejects.toThrow('WebCodecs')
    expect(createFrameReader).not.toHaveBeenCalled()
  })
})
