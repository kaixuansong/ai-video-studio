import { getAssetFileUrl } from '@/shared/api/assets'
import { createFrameReader } from '@/shared/media/frameReader'

// 这不是播放队列。只限制缩略图取帧串行，防止多个片段同时打开大量解码器。
let queue: Promise<void> = Promise.resolve()
// 只保留成功的小JPEG字符串，不保留reader/VideoFrame/待完成Promise。
// Map按最近使用顺序排列，最多40组（封面也算一组）；刷新页面后自然清空。
const imageCache = new Map<string, string[]>()
const maxCachedGroups = 40

export function readTimelineThumbnails(assetId: string, sourceStart: number, sourceEnd: number, cancel: AbortSignal) {
  return readImages(assetId, { start: sourceStart, end: sourceEnd }, cancel)
}

// 封面和时间线共用同一条取帧队列，不再为每张素材卡常驻一个video。
export async function readAssetThumbnail(assetId: string, cancel: AbortSignal) {
  return (await readImages(assetId, null, cancel))[0]!
}

function readImages(assetId: string, range: { start: number; end: number } | null, cancel: AbortSignal) {
  // 封面与六帧轨道图分开；保留原始秒数，不舍入后误用相邻范围的图片。
  const key = JSON.stringify(range ? [assetId, 'timeline', range.start, range.end] : [assetId, 'cover'])
  const result = queue.then(async () => {
    cancel.throwIfAborted() // 等待期间已经切换范围/离页的任务不再读取文件。
    // 在队列内检查：前一个同范围请求刚完成，后一个也能直接命中。
    // 各请求仍持有自己的signal，不会因为共享Promise被别的片段连带取消。
    const cached = imageCache.get(key)
    if (cached) {
      imageCache.delete(key)
      imageCache.set(key, cached) // 使用过的移到末尾，最久未用的留在开头。
      return [...cached] // 只复制数组，图片字符串复用；调用方不修改缓存数组。
    }
    if (!window.isSecureContext || !('VideoDecoder' in window)) {
      throw new Error('缩略图需要支持WebCodecs的桌面Chrome或Edge')
    }
    // 超时只取消本次缩略图，不影响播放器、工程或后续排队任务。
    const signal = AbortSignal.any([cancel, AbortSignal.timeout(15000)])
    const reader = createFrameReader(getAssetFileUrl(assetId), () => reader.dispose())
    const dispose = () => reader.dispose()
    signal.addEventListener('abort', dispose, { once: true })
    try {
      const metadata = await reader.readMetadata()
      signal.throwIfAborted()
      // 封面取开头约0.1秒的一帧；时间线保持原来的六个区间中点。
      const sourceStart = range?.start ?? metadata.startTimestamp
      const sourceEnd = range?.end ?? metadata.startTimestamp + Math.min(.2, metadata.duration)
      const count = range ? 6 : 1
      if (sourceEnd > metadata.startTimestamp + metadata.duration + 0.000001) {
        throw new Error('片段范围超出实际视频轨道')
      }
      const canvas = document.createElement('canvas')
      canvas.width = 160
      canvas.height = 90
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法创建缩略图画布')
      const images: string[] = []
      for (let index = 0; index < count; index++) {
        // 取六个等分区间的中点，不采到右端点/下一个片段；始终使用源素材时间。
        const sourceTime = sourceStart + (index + 0.5) / count * (sourceEnd - sourceStart)
        // reader的界面时间从首帧归零；编辑器的源时间沿用video.currentTime。
        const sample = await reader.getSample(sourceTime - metadata.startTimestamp)
        try {
          signal.throwIfAborted()
          if (!sample) throw new Error('片段内没有可读取的视频帧')
          sample.drawWithFit(context, { fit: 'cover' })
          images.push(canvas.toDataURL('image/jpeg', 0.7))
        } finally {
          sample?.close() // 绘制失败或任务取消也要释放已经取得的帧。
        }
      }
      signal.throwIfAborted()
      imageCache.set(key, [...images]) // 完整取帧成功才保存，失败和取消不缓存。
      if (imageCache.size > maxCachedGroups) imageCache.delete(imageCache.keys().next().value!)
      return images
    } finally {
      signal.removeEventListener('abort', dispose)
      reader.dispose()
    }
  })
  // 某段失败不能阻断后续段；原始result仍将错误交给该段组件显示。
  queue = result.then(() => undefined, () => undefined)
  return result
}
