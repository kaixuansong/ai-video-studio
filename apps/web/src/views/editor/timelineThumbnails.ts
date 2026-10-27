import { getAssetFileUrl } from '@/shared/api/assets'
import { createFrameReader } from '@/shared/media/frameReader'

// 这不是播放队列。只限制缩略图取帧串行，防止多个片段同时打开大量解码器。
let queue: Promise<void> = Promise.resolve()

export function readTimelineThumbnails(assetId: string, sourceStart: number, sourceEnd: number, cancel: AbortSignal) {
  const result = queue.then(async () => {
    cancel.throwIfAborted() // 等待期间已经切换范围/离页的任务不再读取文件。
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
      if (sourceEnd > metadata.startTimestamp + metadata.duration + 0.000001) {
        throw new Error('片段范围超出实际视频轨道')
      }
      const canvas = document.createElement('canvas')
      canvas.width = 160
      canvas.height = 90
      const context = canvas.getContext('2d')
      if (!context) throw new Error('无法创建缩略图画布')
      const images: string[] = []
      for (let index = 0; index < 6; index++) {
        // 取六个等分区间的中点，不采到右端点/下一个片段；始终使用源素材时间。
        const sourceTime = sourceStart + (index + 0.5) / 6 * (sourceEnd - sourceStart)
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
