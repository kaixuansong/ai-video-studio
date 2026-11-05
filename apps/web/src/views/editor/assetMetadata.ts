import { getAssetFileUrl } from '@/shared/api/assets'

// 仅临时探测元数据，完成即释放；它不是编辑器的第二个播放器。
export function readAssetMetadata(assetId: string, signal: AbortSignal, kind: 'video' | 'audio' = 'video'): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const media = document.createElement(kind)
    let settled = false
    const timer = window.setTimeout(() => finish(new Error('读取素材时长超时，请重试')), 15000)
    function finish(error?: Error) {
      if (settled) return
      settled = true
      const metadata = { duration: media.duration,
        width: media instanceof HTMLVideoElement ? media.videoWidth : 0,
        height: media instanceof HTMLVideoElement ? media.videoHeight : 0 }
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      media.onloadedmetadata = null
      media.onerror = null
      media.removeAttribute('src')
      media.load() // 释放本次元数据读取的媒体资源。
      if (error) reject(error)
      else resolve(metadata)
    }
    function cancel() { finish(new Error('素材读取已取消')) }
    media.onloadedmetadata = () => {
      if (!Number.isFinite(media.duration) || media.duration <= 0 || media.duration > 3600) {
        finish(new Error('请使用时长不超过1小时的可播放素材'))
      } else finish()
    }
    media.onerror = () => finish(new Error('读取素材失败，原有时间线未改变'))
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) { cancel(); return }
    media.preload = 'metadata'
    media.src = getAssetFileUrl(assetId)
  })
}

export async function readAssetDuration(assetId: string, signal: AbortSignal, kind: 'video' | 'audio' = 'video') {
  return (await readAssetMetadata(assetId, signal, kind)).duration
}
