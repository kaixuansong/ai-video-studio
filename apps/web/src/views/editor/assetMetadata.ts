import { getAssetFileUrl } from '@/shared/api/assets'

// 导入第二个素材时用独立元素读时长，不把正在预览的A换成尚未验证的B。
// 这里只读元数据，不重新编码，也不把生成请求的整数时长当作真实文件时长。
export function readAssetDuration(assetId: string, signal: AbortSignal): Promise<number> {
  return new Promise((resolve, reject) => {
    const video = document.createElement('video')
    let settled = false
    const timer = window.setTimeout(() => finish(new Error('读取素材时长超时，请重试')), 15000)
    function finish(error?: Error) {
      if (settled) return
      settled = true
      const duration = video.duration
      window.clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      video.onloadedmetadata = null
      video.onerror = null
      video.removeAttribute('src')
      video.load() // 释放本次元数据读取的媒体资源。
      if (error) reject(error)
      else resolve(duration)
    }
    function cancel() { finish(new Error('素材读取已取消')) }
    video.onloadedmetadata = () => {
      if (!Number.isFinite(video.duration) || video.duration <= 0 || video.duration > 3600) {
        finish(new Error('请使用时长不超过1小时的可播放视频'))
      } else finish()
    }
    video.onerror = () => finish(new Error('读取素材失败，原有时间线未改变'))
    signal.addEventListener('abort', cancel, { once: true })
    if (signal.aborted) { cancel(); return }
    video.preload = 'metadata'
    video.src = getAssetFileUrl(assetId)
  })
}
