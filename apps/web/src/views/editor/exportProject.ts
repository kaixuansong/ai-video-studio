import { Combinator, OffscreenSprite, type IClip } from '@webav/av-cliper'
import { getAssetFileUrl } from '@/shared/api/assets'
import { audioClipEnd, type AudioClip, type ProjectAsset, type Subtitle } from '@/shared/api/editorProjects'
import { BunnyVideoClip, readAudioRange } from '@/shared/media/webavSources'
import { buildProjectClips, type SourceClip } from './projectTimeline'
import { ProjectSubtitleClip } from './ProjectSubtitleClip'

export type ExportSnapshot = { assets: ProjectAsset[]; clips: SourceClip[]; subtitles: Subtitle[]; audioClips: AudioClip[] }
export type ExportProgress = { phase: 'preparing' | 'encoding'; percent: number }
export const PROJECT_EXPORT = { width: 1280, height: 720, fps: 30, bitrate: 2_500_000,
  maxDuration: 30, maxClips: 10, maxSourceDuration: 60, maxInputBytes: 150 * 1024 * 1024 }
const us = (seconds: number) => Math.round(seconds * 1e6)

// 工程已由接口/人工编辑入口校验；这里只检查本次导出容量，不重建编辑规则。
export function buildExportPlan(snapshot: ExportSnapshot) {
  const videos = buildProjectClips(snapshot.clips)
  const duration = Math.max(videos[videos.length - 1]?.projectEnd ?? 0,
    ...snapshot.subtitles.map(s => s.end), ...snapshot.audioClips.map(audioClipEnd))
  if (duration <= 0 || duration > PROJECT_EXPORT.maxDuration || videos.length > PROJECT_EXPORT.maxClips) {
    throw new Error('当前导出支持有内容的短工程：成片不超过30秒，视频最多10段；不会自动截短工程')
  }
  // 音乐duration是原文件长度，不是导出长度；实际保留范围已计入上面的成片时长。
  if (snapshot.assets.some(a => a.duration !== null && a.duration > PROJECT_EXPORT.maxSourceDuration && videos.some(v => v.assetId === a.id))) {
    throw new Error('当前导出仅支持原视频不超过60秒；未使用的项目素材不影响导出')
  }
  return { videos, duration }
}

// 库会内部clone，且输出前失败时不销毁已添加的clone。为这一导出任务登记它们。
class OwnedClip implements IClip {
  constructor(private source: IClip, private owned: Set<IClip>) { owned.add(source) }
  get meta() { return this.source.meta }
  get ready() { return this.source.ready }
  tick(time: number) { return this.source.tick(time) }
  async clone(): Promise<this> { return new OwnedClip(await this.source.clone(), this.owned) as this }
  destroy() { this.source.destroy() }
}

export async function exportProject(snapshot: ExportSnapshot, signal: AbortSignal,
  onProgress: (value: ExportProgress) => void): Promise<Blob> {
  const plan = buildExportPlan(snapshot)
  const { width, height, fps, bitrate } = PROJECT_EXPORT
  if (!window.isSecureContext || !(await Combinator.isSupported({ width, height, bitrate }))) {
    throw new Error('成片导出需要支持WebCodecs/H.264/AAC的桌面Chrome或Edge及HTTPS或localhost')
  }
  signal.throwIfAborted()
  const files = new Map<string, Blob>(), owned = new Set<IClip>()
  const compositor = new Combinator({ width, height, fps, bitrate, bgColor: '#000000' })
  let loadedBytes = 0, outputStarted = false
  const stop = () => { if (outputStarted) compositor.destroy() }
  signal.addEventListener('abort', stop, { once: true })

  async function readFile(id: string, audio = false) {
    const cached = files.get(id)
    if (cached) return cached
    const limit = Math.min((audio ? 20 : 100) * 1024 * 1024, PROJECT_EXPORT.maxInputBytes - loadedBytes)
    const response = await fetch(getAssetFileUrl(id), { signal })
    if (!response.ok) throw new Error(`读取导出素材失败：${response.status}`)
    if (Number(response.headers.get('Content-Length')) > limit) {
      await response.body?.cancel()
      throw new Error('素材超过导出文件限制：视频100MB、音乐20MB、合计150MB')
    }
    const file = await response.blob()
    signal.throwIfAborted()
    if (!file.size || file.size > limit) throw new Error('导出素材为空或超过文件容量限制')
    loadedBytes += file.size; files.set(id, file)
    return file
  }

  async function add(source: IClip, start: number, duration: number, video = false) {
    const sprite = new OffscreenSprite(new OwnedClip(source, owned))
    try {
      await sprite.ready
      signal.throwIfAborted()
      sprite.time = { offset: us(start), duration: us(duration) }
      if (video) {
        const scale = Math.min(width / source.meta.width, height / source.meta.height)
        sprite.rect.w = source.meta.width * scale; sprite.rect.h = source.meta.height * scale
        sprite.rect.x = (width - sprite.rect.w) / 2; sprite.rect.y = (height - sprite.rect.h) / 2
      }
      await compositor.addSprite(sprite)
      signal.throwIfAborted()
    } finally { sprite.destroy() }
  }

  try {
    onProgress({ phase: 'preparing', percent: 0 })
    for (const clip of plan.videos) {
      const file = await readFile(clip.assetId)
      const range = { start: clip.sourceStart, end: clip.sourceEnd }
      const video = new BunnyVideoClip(file, range, PROJECT_EXPORT.maxSourceDuration)
      owned.add(video)
      await video.ready
      signal.throwIfAborted()
      const duration = clip.projectEnd - clip.projectStart, hasAudio = video.hasAudio, volume = clip.volume ?? 1
      await add(video, clip.projectStart, duration, true)
      // 静音只跳过这一片段的原声，背景音乐仍独立合成；旧工程缺省为100%。
      if (hasAudio && volume > 0) await add(await readAudioRange(file, range, volume, signal,
        { maxKeptDuration: PROJECT_EXPORT.maxDuration, allowSilenceTail: true }), clip.projectStart, duration)
    }
    for (const audio of snapshot.audioClips) {
      const source = await readAudioRange(await readFile(audio.assetId, true),
        { start: audio.sourceStart, end: audio.sourceEnd }, audio.volume, signal, { maxKeptDuration: PROJECT_EXPORT.maxDuration })
      await add(source, audio.start, audio.sourceEnd - audio.sourceStart)
    }
    // 字幕最后添加，覆盖视频，保留独立样式与重叠顺序。
    if (snapshot.subtitles.length) await add(new ProjectSubtitleClip(snapshot.subtitles, width, height, plan.duration), 0, plan.duration)
    signal.throwIfAborted()
    compositor.on('OutputProgress', value => onProgress({ phase: 'encoding', percent: Math.floor(value * 100) }))
    onProgress({ phase: 'encoding', percent: 0 })
    const stream = compositor.output({ maxTime: us(plan.duration) })
    outputStarted = true
    if (signal.aborted) stop()
    const blob = await new Response(stream).blob()
    signal.throwIfAborted() // 取消时正常关闭的半份流不能下载。
    return new Blob([blob], { type: 'video/mp4' })
  } finally {
    signal.removeEventListener('abort', stop)
    compositor.destroy()
    owned.forEach(clip => clip.destroy())
    files.clear()
  }
}
