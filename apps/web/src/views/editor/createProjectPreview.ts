import { audioClipEnd, getSnapshotAudioClips, type ProjectSnapshot } from '@/shared/api/editorProjects'
import { buildProjectClips } from './projectTimeline'
import { ProjectSubtitleClip } from './ProjectSubtitleClip'
import { createPreviewStage, PREVIEW_SIZE } from './createPreviewStage'
import { StreamingVideoClip } from './StreamingVideoClip'
import { readPreviewAudio } from './previewAudio'
import { createPreviewResources, type PreviewResources } from './previewResources'
import type { VisibleSprite } from '@webav/av-cliper'

export function buildPreviewPlan(snapshot: ProjectSnapshot) {
  const videos = buildProjectClips(snapshot.clips)
  const audio = [...getSnapshotAudioClips(snapshot)].sort((a, b) => a.start - b.start)
  const subtitles = snapshot.subtitles ?? []
  const duration = Math.max(videos[videos.length - 1]?.projectEnd ?? 0, ...audio.map(audioClipEnd), ...subtitles.map(s => s.end))
  if (duration <= 0) throw new Error('时间线没有可预览内容')
  // 容量由原工程Schema负责：200视频片段、100音频和字幕，不再另设30秒/10段实验限制。
  return { videos, audio, subtitles, duration }
}

// 视频只保留当前位置及下一片段；音频按5秒小窗口读取，长音乐不整首解码。
const AUDIO_WINDOW = 5
function nearby<T>(items: readonly T[], time: number, end: (item: T) => number) {
  const index = items.findIndex(item => time < end(item))
  return index < 0 ? [] : items.slice(index, index + 2)
}
type AudioWindow = { key: string; assetId: string; offset: number; start: number; end: number; volume: number; original: boolean }
function audioWindows(id: string, assetId: string, offset: number, start: number, end: number,
  volume: number, time: number, original: boolean): AudioWindow[] {
  if (volume === 0) return []
  const first = Math.max(0, Math.floor((time - offset) / AUDIO_WINDOW))
  return [first, first + 1].filter(i => i * AUDIO_WINDOW < end - start).map(i => ({
    key: id + ':' + i, assetId, offset: offset + i * AUDIO_WINDOW,
    start: start + i * AUDIO_WINDOW, end: Math.min(end, start + (i + 1) * AUDIO_WINDOW), volume, original,
  }))
}

export async function createProjectPreview(host: HTMLElement, snapshot: ProjectSnapshot, signal: AbortSignal,
  onTime: (time: number) => void, onPaused: () => void,
  options: { resources?: PreviewResources; start?: number; onError?: (reason: unknown) => void } = {}) {
  signal.throwIfAborted()
  const plan = buildPreviewPlan(snapshot), resources = options.resources ?? createPreviewResources()
  const controller = new AbortController(), abort = () => controller.abort()
  signal.addEventListener('abort', abort, { once: true })
  const live = new Map<string, { sprites: VisibleSprite[]; hasAudio?: boolean }>()
  let closed = false, manualSeek = true, requestedTime = options.start ?? 0, preparedKey = ''
  let preparing: Promise<void> | null = null
  const stage = createPreviewStage(host, controller.signal, time => {
    onTime(time)
    if (!manualSeek && !closed) void prepare(time).catch(fail)
  }, onPaused)

  function destroy() {
    if (closed) return
    closed = true
    signal.removeEventListener('abort', abort)
    controller.abort()
    stage.destroy()
    live.clear()
    if (!options.resources) resources.clear()
  }
  function fail(reason: unknown) {
    if (closed) return
    stage.canvas.pause()
    destroy()
    options.onError?.(reason)
  }
  function windowAt(time: number) {
    time = Math.max(0, Math.min(time, plan.duration - .000001))
    const videos = nearby(plan.videos, time, c => c.projectEnd)
    const audio = [
      ...videos.flatMap(c => audioWindows('original:' + c.id, c.assetId, c.projectStart,
        c.sourceStart, c.sourceEnd, c.volume ?? 1, time, true)),
      ...nearby(plan.audio, time, audioClipEnd).flatMap(c => audioWindows('music:' + c.id, c.assetId,
        c.start, c.sourceStart, c.sourceEnd, c.volume, time, false)),
    ]
    const keys = [...videos.map(c => 'video:' + c.id), ...audio.map(a => a.key)]
    return { videos, audio, keys, key: keys.join('|') }
  }
  async function updateWindow(time: number) {
    const window = windowAt(time)
    for (const clip of window.videos) {
      controller.signal.throwIfAborted()
      const key = 'video:' + clip.id
      if (live.has(key)) continue
      const file = await resources.readFile(clip.assetId, 'video', controller.signal)
      const source = new StreamingVideoClip(file, clip.sourceStart, clip.sourceEnd, 3600)
      const sprite = await stage.add(source, clip.projectStart, clip.projectEnd - clip.projectStart,
        true, Math.max(0, Math.min(time - clip.projectStart, clip.projectEnd - clip.projectStart - .000001)))
      live.set(key, { sprites: [sprite], hasAudio: source.hasAudio })
    }
    for (const clip of window.audio) {
      controller.signal.throwIfAborted()
      if (live.has(clip.key)) continue
      const videoKey = clip.original ? 'video:' + clip.key.slice('original:'.length, clip.key.lastIndexOf(':')) : ''
      if (clip.original && !live.get(videoKey)?.hasAudio) { live.set(clip.key, { sprites: [] }); continue }
      const file = await resources.readFile(clip.assetId, clip.original ? 'video' : 'audio', controller.signal)
      const source = await readPreviewAudio(resources, clip.assetId, file, clip.start, clip.end,
        clip.volume, controller.signal, clip.original)
      controller.signal.throwIfAborted()
      const sprites = source ? [await stage.add(source, clip.offset, clip.end - clip.start)] : []
      live.set(clip.key, { sprites })
    }
    preparedKey = window.key
  }
  function prepare(time: number): Promise<void> {
    requestedTime = time
    if (preparing) return preparing
    if (windowAt(time).key === preparedKey) return Promise.resolve()
    preparing = (async () => {
      do {
        const target = requestedTime
        await updateWindow(target)
        controller.signal.throwIfAborted()
      } while (windowAt(requestedTime).key !== preparedKey)
      // 最新目标全部备好后才释放旧对象。连续定位的中间目标也不能先清掉旧画面。
      const keys = windowAt(requestedTime).keys
      for (const [key, entry] of live) if (!keys.includes(key)) {
        for (const sprite of entry.sprites) stage.canvas.removeSprite(sprite)
        live.delete(key)
      }
    })().finally(() => { preparing = null })
    return preparing
  }
  async function seek(time: number) {
    manualSeek = true
    stage.canvas.pause()
    try {
      await prepare(time)
      controller.signal.throwIfAborted()
      await stage.present(Math.min(Math.round(time * 1e6), Math.round(plan.duration * 1e6) - 1))
    } finally { manualSeek = false }
  }
  try {
    // 始终保留一层透明字幕。拖动草稿只更新文字层，不重建视频或音频。
    let subtitle = await stage.add(new ProjectSubtitleClip(plan.subtitles, PREVIEW_SIZE.width, PREVIEW_SIZE.height, plan.duration),
      0, plan.duration, false, options.start ?? 0, 10)
    await seek(options.start ?? 0)
    async function updateSubtitles(items: ProjectSnapshot['subtitles'], time: number) {
      // VisibleSprite会缓存同一时间的帧，没有公开invalidate。只替换廉价文字层，
      // 预先画好当前时刻再交接，不伪造播放时间、不触碰视频/音频解码窗口。
      const next = await stage.add(new ProjectSubtitleClip(items ?? [], PREVIEW_SIZE.width, PREVIEW_SIZE.height, plan.duration),
        0, plan.duration, false, Math.min(time, plan.duration - .000001), 10)
      stage.canvas.removeSprite(subtitle)
      subtitle = next
    }
    return { canvas: stage.canvas, destroy, plan, seek, updateSubtitles,
      get activeCount() { return live.size } }
  } catch (reason) { destroy(); throw reason }
}
