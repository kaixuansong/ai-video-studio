import { getAssetFileUrl } from '@/shared/api/assets'

export type PreviewPcm = readonly [Float32Array, Float32Array]

// 属于一个编辑器工程，不属于某次预览快照。只存文件/只读PCM，不存播放器和解码器。
// 两种缓存分别按字节淘汰；它们不是整个页面/显存占用的保证。
export function createPreviewResources(fileBudget = 150 * 1024 * 1024, pcmBudget = 32 * 1024 * 1024) {
  const files = new Map<string, Blob>(), audio = new Map<string, PreviewPcm>()
  let fileBytes = 0, pcmBytes = 0, generation = 0
  return {
    async readFile(id: string, kind: 'video' | 'audio', signal: AbortSignal) {
      signal.throwIfAborted()
      const cached = files.get(id)
      if (cached) { files.delete(id); files.set(id, cached); return cached }
      const version = generation, limit = (kind === 'audio' ? 20 : 100) * 1024 * 1024
      const response = await fetch(getAssetFileUrl(id), { signal })
      if (!response.ok) throw new Error(`读取预览素材失败：HTTP ${response.status}`)
      if (Number(response.headers.get('Content-Length')) > limit) {
        await response.body?.cancel()
        throw new Error(`素材文件超过${limit / 1024 / 1024}MB上限`)
      }
      const file = await response.blob()
      signal.throwIfAborted()
      if (generation !== version) throw new Error('工程已切换，本次素材读取已失效')
      if (!file.size || file.size > limit) throw new Error('素材为空或超过文件大小上限')
      // 两个读取可能交错完成；同一文件只计入缓存字节一次，不共享会被取消的请求。
      const completed = files.get(id)
      if (completed) return completed
      // 不共享在途Promise：快照取消只取消自己的读取，失败和取消不进入缓存。
      if (file.size <= fileBudget) {
        while (fileBytes + file.size > fileBudget) {
          const key = files.keys().next().value!
          fileBytes -= files.get(key)!.size; files.delete(key)
        }
        files.set(id, file); fileBytes += file.size
      }
      return file
    },
    getPcm(key: string) {
      const pcm = audio.get(key)
      if (pcm) { audio.delete(key); audio.set(key, pcm) }
      return pcm
    },
    setPcm(key: string, pcm: PreviewPcm) {
      const bytes = pcm[0].byteLength + pcm[1].byteLength
      if (bytes > pcmBudget || audio.has(key)) return
      while (pcmBytes + bytes > pcmBudget) {
        const oldest = audio.keys().next().value!, old = audio.get(oldest)!
        pcmBytes -= old[0].byteLength + old[1].byteLength; audio.delete(oldest)
      }
      audio.set(key, pcm); pcmBytes += bytes
    },
    clear() { generation++; files.clear(); audio.clear(); fileBytes = 0; pcmBytes = 0 },
    get epoch() { return generation },
    get stats() { return { fileBytes, pcmBytes, files: files.size, audioRanges: audio.size } },
  }
}
export type PreviewResources = ReturnType<typeof createPreviewResources>
