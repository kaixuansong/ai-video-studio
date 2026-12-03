import { getAssetFileUrl } from '@/shared/api/assets'
import { reactive } from 'vue'
import { createFrameReader, type FrameMetadata, type FrameReader } from '@/shared/media/frameReader'

type Range = { start: number; end: number } | null
type Request = { range: Range; resolve: (images: string[]) => void; reject: (error: unknown) => void }
type AssetJob = { assetId: string; requests: Set<Request>; controller: AbortController }
type AssetFrames = { metadata: FrameMetadata; images: Map<number, string> }

const jobs = new Map<string, AssetJob>()
const waiting: AssetJob[] = []
const cache = new Map<string, AssetFrames>()
const maxParallelAssets = 2
const maxCachedAssets = 10
const maxFramesPerAsset = 24 // 最多240张小JPEG，不保留解码器或VideoFrame。
let active = 0
const retryVersions = reactive(new Map<string, number>())

export function getThumbnailRetryVersion(assetId: string) {
  return retryVersions.get(assetId) ?? 0
}

// 手动重试只使该素材失效；封面和所有片段通过同一个版本重新加入批次。
export function retryAssetThumbnails(assetId: string) {
  cache.delete(assetId)
  retryVersions.set(assetId, getThumbnailRetryVersion(assetId) + 1)
}

export function readTimelineThumbnails(assetId: string, sourceStart: number, sourceEnd: number, cancel: AbortSignal) {
  return readImages(assetId, { start: sourceStart, end: sourceEnd }, cancel)
}

export async function readAssetThumbnail(assetId: string, cancel: AbortSignal) {
  return (await readImages(assetId, null, cancel))[0]!
}

function sampleTimes(range: Range, metadata: FrameMetadata) {
  const start = range?.start ?? metadata.startTimestamp
  const end = range?.end ?? metadata.startTimestamp + Math.min(.2, metadata.duration)
  if (end > metadata.startTimestamp + metadata.duration + .000001) throw new Error('片段范围超出实际视频轨道')
  const count = range ? 6 : 1
  return Array.from({ length: count }, (_, index) => start + (index + .5) / count * (end - start))
}

async function readImages(assetId: string, range: Range, cancel: AbortSignal): Promise<string[]> {
  cancel.throwIfAborted()
  const cached = cache.get(assetId)
  if (cached) {
    const times = sampleTimes(range, cached.metadata)
    if (times.every(time => cached.images.has(time))) {
      cache.delete(assetId)
      cache.set(assetId, cached)
      return times.map(time => cached.images.get(time)!)
    }
  }
  if (!window.isSecureContext || !('VideoDecoder' in window)) {
    throw new Error('缩略图需要支持WebCodecs的桌面Chrome或Edge')
  }
  let job = jobs.get(assetId)
  if (!job) {
    job = { assetId, requests: new Set(), controller: new AbortController() }
    jobs.set(assetId, job)
    waiting.push(job)
    // 同一轮组件挂载的封面和片段先收集起来，再按素材调度。
    queueMicrotask(startNext)
  }
  const currentJob = job
  return new Promise((resolve, reject) => {
    const remove = () => {
      currentJob.requests.delete(request)
      cancel.removeEventListener('abort', onAbort)
    }
    const request: Request = {
      range,
      resolve: images => { remove(); resolve(images) },
      reject: error => { remove(); reject(error) },
    }
    const onAbort = () => {
      request.reject(cancel.reason)
      // 只取消自己的请求；同素材的其他片段仍需要这些帧。
      if (!currentJob.requests.size) {
        currentJob.controller.abort()
        if (jobs.get(assetId) === currentJob) jobs.delete(assetId)
      }
    }
    currentJob.requests.add(request)
    cancel.addEventListener('abort', onAbort, { once: true })
  })
}

function startNext() {
  while (active < maxParallelAssets && waiting.length) {
    const job = waiting.shift()!
    if (!job.requests.size) continue
    active++
    void loadAsset(job).catch(error => {
      for (const request of job.requests) request.reject(error)
    }).finally(() => {
      active--
      startNext()
    })
  }
}

async function loadAsset(job: AssetJob) {
  const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(15000)])
  const cached = cache.get(job.assetId)
  let metadata = cached?.metadata
  const images = new Map(cached?.images)
  let reader: FrameReader | null = null
  let readError: unknown
  const dispose = () => reader?.dispose()
  const onReadError = (error: unknown) => { readError = error; dispose() }
  signal.addEventListener('abort', dispose, { once: true })
  try {
    if (!metadata) {
      reader = createFrameReader(getAssetFileUrl(job.assetId), onReadError)
      metadata = await reader.readMetadata()
      signal.throwIfAborted()
    }
    const canvas = document.createElement('canvas')
    canvas.width = 160
    canvas.height = 90
    const context = canvas.getContext('2d')
    if (!context) throw new Error('无法创建缩略图画布')

    while (job.requests.size) {
      signal.throwIfAborted()
      const batch: { request: Request; times: number[] }[] = []
      for (const request of job.requests) {
        try { batch.push({ request, times: sampleTimes(request.range, metadata) }) }
        catch (error) { request.reject(error) }
      }
      // 不同范围仍保留各自的六个中点，只合并相同源时间，不近似替换图片。
      const missing = [...new Set(batch.flatMap(item => item.times))]
        .filter(time => !images.has(time)).sort((a, b) => a - b)
      if (missing.length) {
        if (!reader) {
          reader = createFrameReader(getAssetFileUrl(job.assetId), onReadError)
          await reader.readMetadata()
          signal.throwIfAborted()
        }
        let index = 0
        const startTimestamp = metadata.startTimestamp
        const times = missing.map(time => time - startTimestamp)
        for await (const sample of reader.getSamples(times)) {
          try {
            signal.throwIfAborted()
            if (!sample) throw new Error('片段内没有可读取的视频帧')
            sample.drawWithFit(context, { fit: 'cover' })
            const time = missing[index++]!
            images.set(time, canvas.toDataURL('image/jpeg', .7))
            // 素材封面只有一帧，读到就显示，不让它等待整条时间线的取帧。
            for (const { request, times } of batch) {
              if (!request.range && job.requests.has(request) && images.has(times[0]!)) {
                request.resolve([images.get(times[0]!)!])
              }
            }
          } finally { sample?.close() }
        }
        signal.throwIfAborted()
      }
      // 一次批量完成后，同素材的封面和多个片段一起取得结果。
      const recent = new Map([...images].slice(-maxFramesPerAsset))
      cache.delete(job.assetId)
      cache.set(job.assetId, { metadata, images: recent })
      if (cache.size > maxCachedAssets) cache.delete(cache.keys().next().value!)
      for (const { request, times } of batch) {
        if (job.requests.has(request)) request.resolve(times.map(time => images.get(time)!))
      }
      // 取帧期间新加入的同素材请求，在同一个reader上补齐缺少的时间点。
    }
  } catch (error) {
    // dispose可能只留下“读取已关闭”；保留真正的网络错误或超时原因。
    throw signal.aborted ? signal.reason : readError ?? error
  } finally {
    // 先移除已结束的任务，避免请求回调又加入一个已经退出的批次。
    if (jobs.get(job.assetId) === job) jobs.delete(job.assetId)
    signal.removeEventListener('abort', dispose)
    reader?.dispose()
  }
}
